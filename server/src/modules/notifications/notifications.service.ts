import type { Db, Executor } from '../../db/database.js';
import { AppError } from '../../domain/errors.js';
import type { NotificationType } from '../../domain/types.js';
import { QUEUES, type JobQueue } from '../../queue/boss.js';
import type { EmailSender } from '../../simulators/email-sender.js';
import { recordOrderEvent } from '../orders/order-events.js';
import type { RenderedEmail } from './email-templates.js';

const LABEL: Record<NotificationType, string> = {
  order_confirmation: 'Order confirmation email',
  refund_confirmation: 'Refund confirmation email',
};

/**
 * Emails use the transactional outbox pattern:
 *  1. `enqueueInTx` writes a `notifications` row AND the pg-boss job inside the caller's
 *     transaction (e.g. the payment). The payment commits without waiting for any email I/O.
 *  2. A worker calls `deliver` asynchronously. Provider errors are rethrown so pg-boss retries
 *     with exponential backoff; the payment/order is never touched by email failures.
 *  3. If all retries fail the job is dead-lettered and `markFailed` flags the notification,
 *     which can be retried later (`retry`) — the email is never silently lost.
 */
export class NotificationsService {
  constructor(
    private readonly db: Db,
    private readonly queue: JobQueue,
    private readonly sender: EmailSender,
  ) {}

  async enqueueInTx(
    tx: Executor,
    params: { orderId: string; type: NotificationType; recipient: string; email: RenderedEmail },
  ): Promise<void> {
    const row = await tx
      .insertInto('notifications')
      .values({
        order_id: params.orderId,
        type: params.type,
        recipient: params.recipient,
        subject: params.email.subject,
        body: params.email.body,
        status: 'pending',
      })
      // One email of each type per order, even if the triggering code ran twice.
      .onConflict((oc) => oc.columns(['order_id', 'type']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (row) await this.queue.enqueue(tx, QUEUES.emailSend, { notificationId: row.id });
  }

  /** Worker handler. Idempotent: a notification already sent is skipped. */
  async deliver(notificationId: string): Promise<'sent' | 'skipped'> {
    const notification = await this.db
      .updateTable('notifications')
      .set((eb) => ({ attempts: eb('attempts', '+', 1) }))
      .where('id', '=', notificationId)
      .where('status', '!=', 'sent')
      .returningAll()
      .executeTakeFirst();
    if (!notification) return 'skipped';

    try {
      await this.sender.send({
        idempotencyKey: notification.id,
        to: notification.recipient,
        subject: notification.subject,
        body: notification.body,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.db.transaction().execute(async (tx) => {
        await tx.updateTable('notifications').set({ last_error: message }).where('id', '=', notificationId).execute();
        await recordOrderEvent(
          tx,
          notification.order_id,
          'notification.attempt_failed',
          `${LABEL[notification.type]} attempt ${notification.attempts} failed: ${message}. Will retry.`,
        );
      });
      throw error; // let the queue retry with backoff
    }

    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('notifications')
        .set({ status: 'sent', sent_at: new Date(), last_error: null })
        .where('id', '=', notificationId)
        .execute();
      await recordOrderEvent(tx, notification.order_id, 'notification.sent', `${LABEL[notification.type]} sent to ${notification.recipient}.`);
    });
    return 'sent';
  }

  /** Dead-letter handler: retries exhausted. Flag it so it's visible and can be re-sent. */
  async markFailed(notificationId: string): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      const n = await tx
        .updateTable('notifications')
        .set({ status: 'failed' })
        .where('id', '=', notificationId)
        .where('status', '=', 'pending')
        .returning(['order_id', 'type'])
        .executeTakeFirst();
      if (n) {
        await recordOrderEvent(tx, n.order_id, 'notification.failed', `${LABEL[n.type]} could not be delivered after all retries.`);
      }
    });
  }

  /** Manual re-send of a failed notification (e.g. after a provider outage). */
  async retry(orderId: string, notificationId: string): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      const n = await tx
        .selectFrom('notifications')
        .select(['id', 'status', 'type'])
        .where('id', '=', notificationId)
        .where('order_id', '=', orderId)
        .forUpdate()
        .executeTakeFirst();
      if (!n) throw new AppError('NOTIFICATION_NOT_FOUND', 'Notification not found.');
      if (n.status !== 'failed') {
        throw new AppError('INVALID_ORDER_STATE', 'Only failed notifications can be retried.');
      }
      await tx.updateTable('notifications').set({ status: 'pending' }).where('id', '=', n.id).execute();
      await this.queue.enqueue(tx, QUEUES.emailSend, { notificationId: n.id });
      await recordOrderEvent(tx, orderId, 'notification.retry_requested', `${LABEL[n.type]} re-send requested.`);
    });
  }
}
