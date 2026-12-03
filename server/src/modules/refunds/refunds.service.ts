import { sql } from 'kysely';
import type { Db } from '../../db/database.js';
import { AppError } from '../../domain/errors.js';
import { formatMoney } from '../../domain/money.js';
import { QUEUES, type JobQueue, type RefundProcessJob } from '../../queue/boss.js';
import type { RefundProvider } from '../../simulators/refund-provider.js';
import { renderRefundConfirmation } from '../notifications/email-templates.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { recordOrderEvent } from '../orders/order-events.js';
import type { OrderDetailsDto, OrderQueries } from '../orders/order-queries.js';

/**
 * Full refunds, processed asynchronously because real refunds go through an external
 * provider that is slow and can fail:
 *   API:    paid ─▶ refund_pending (+ refund row + job, one transaction) ─▶ responds immediately
 *   Worker: calls provider (retried with backoff) ─▶ refunded (+ confirmation email)
 */
export class RefundsService {
  constructor(
    private readonly db: Db,
    private readonly queue: JobQueue,
    private readonly provider: RefundProvider,
    private readonly notifications: NotificationsService,
    private readonly queries: OrderQueries,
  ) {}

  async requestRefund(orderId: string): Promise<OrderDetailsDto> {
    await this.db.transaction().execute(async (tx) => {
      const order = await tx.selectFrom('orders').selectAll().where('id', '=', orderId).forUpdate().executeTakeFirst();
      if (!order) throw new AppError('ORDER_NOT_FOUND', 'Order not found.');
      // Repeating the request is harmless: it's already in progress / done.
      if (order.payment_status === 'refund_pending' || order.payment_status === 'refunded') return;
      if (order.payment_status !== 'paid') {
        throw new AppError('INVALID_ORDER_STATE', `Only paid orders can be refunded (payment status is "${order.payment_status}").`, {
          paymentStatus: order.payment_status,
        });
      }

      const refund = await tx
        .insertInto('refunds')
        .values({ order_id: orderId, amount_minor: order.total_minor, status: 'pending' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await tx
        .updateTable('orders')
        .set({ payment_status: 'refund_pending', updated_at: sql`now()` })
        .where('id', '=', orderId)
        .execute();
      await recordOrderEvent(tx, orderId, 'refund.requested', `Full refund of ${formatMoney(order.total_minor, order.currency)} requested.`);
      const job: RefundProcessJob = { refundId: refund.id };
      await this.queue.enqueue(tx, QUEUES.refundProcess, job);
    });
    return this.queries.getOrder(orderId);
  }

  /** Worker handler. Safe to run more than once for the same refund. */
  async processRefund(refundId: string): Promise<'succeeded' | 'skipped'> {
    const refund = await this.db
      .updateTable('refunds')
      .set((eb) => ({ attempts: eb('attempts', '+', 1) }))
      .where('id', '=', refundId)
      .where('status', '=', 'pending')
      .returningAll()
      .executeTakeFirst();
    if (!refund) return 'skipped';
    const order = await this.db.selectFrom('orders').selectAll().where('id', '=', refund.order_id).executeTakeFirstOrThrow();

    let providerReference: string;
    try {
      ({ providerReference } = await this.provider.refund({
        idempotencyKey: refund.id,
        amountMinor: refund.amount_minor,
        currency: order.currency,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.db.transaction().execute(async (tx) => {
        await tx.updateTable('refunds').set({ last_error: message }).where('id', '=', refundId).execute();
        await recordOrderEvent(tx, order.id, 'refund.attempt_failed', `Refund attempt ${refund.attempts} failed: ${message}. Will retry.`);
      });
      throw error; // retried by the queue with exponential backoff
    }

    await this.db.transaction().execute(async (tx) => {
      const locked = await tx
        .selectFrom('refunds')
        .select('id')
        .where('id', '=', refundId)
        .where('status', '=', 'pending')
        .forUpdate()
        .executeTakeFirst();
      if (!locked) return;
      await tx
        .updateTable('refunds')
        .set({ status: 'succeeded', provider_reference: providerReference, completed_at: sql`now()`, last_error: null })
        .where('id', '=', refundId)
        .execute();
      await tx
        .updateTable('orders')
        .set({ payment_status: 'refunded', status: 'cancelled', refunded_at: sql`now()`, updated_at: sql`now()` })
        .where('id', '=', order.id)
        .where('payment_status', '=', 'refund_pending')
        .execute();
      await recordOrderEvent(
        tx,
        order.id,
        'refund.succeeded',
        `Refund of ${formatMoney(refund.amount_minor, order.currency)} completed (provider ref ${providerReference}).`,
      );
      await this.notifications.enqueueInTx(tx, {
        orderId: order.id,
        type: 'refund_confirmation',
        recipient: order.customer_email,
        email: renderRefundConfirmation({
          reference: order.reference,
          customerName: order.customer_name,
          currency: order.currency,
          totalMinor: refund.amount_minor,
        }),
      });
    });
    return 'succeeded';
  }

  /** Dead-letter handler: the provider kept failing. Needs a human; we never silently drop it. */
  async markFailed(refundId: string): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      const r = await tx
        .updateTable('refunds')
        .set({ status: 'failed' })
        .where('id', '=', refundId)
        .where('status', '=', 'pending')
        .returning('order_id')
        .executeTakeFirst();
      if (r) {
        await recordOrderEvent(tx, r.order_id, 'refund.failed', 'Refund failed after all retries and needs manual attention by support.');
      }
    });
  }
}
