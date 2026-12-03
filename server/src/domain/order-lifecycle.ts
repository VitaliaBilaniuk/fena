import type { OrderAction, PaymentStatus } from './types.js';

/**
 * Order lifecycle (payment status drives it; order status follows):
 *
 *   pending ──pay ok──▶ paid ──refund requested──▶ refund_pending ──provider ok──▶ refunded
 *      │                (order: confirmed)                                         (order: cancelled)
 *      └──10 min without successful payment──▶ expired (order: cancelled)
 *
 * A failed payment attempt keeps the order `pending` so the customer can retry until it expires.
 * Every transition in the services is a guarded UPDATE/locked read on the *current* status, so two
 * racing actors (e.g. a payment and the expiry job) can't both win.
 */
export function availableActions(order: { paymentStatus: PaymentStatus; expiresAt: Date }, now: Date): OrderAction[] {
  switch (order.paymentStatus) {
    case 'pending':
      return order.expiresAt.getTime() > now.getTime() ? ['pay'] : [];
    case 'paid':
      return ['refund'];
    default:
      return [];
  }
}
