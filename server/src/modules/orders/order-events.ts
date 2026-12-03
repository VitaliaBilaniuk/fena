import type { Executor } from '../../db/database.js';

export type OrderEventType =
  | 'order.created'
  | 'payment.failed'
  | 'payment.succeeded'
  | 'order.expired'
  | 'refund.requested'
  | 'refund.attempt_failed'
  | 'refund.succeeded'
  | 'refund.failed'
  | 'notification.sent'
  | 'notification.attempt_failed'
  | 'notification.failed'
  | 'notification.retry_requested';

/** Appends to the order's audit trail (shown as a timeline in the UI). */
export async function recordOrderEvent(
  ex: Executor,
  orderId: string,
  type: OrderEventType,
  message: string,
): Promise<void> {
  await ex.insertInto('order_events').values({ order_id: orderId, type, message }).execute();
}
