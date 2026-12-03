import { sql } from 'kysely';
import type { Db, Tx } from '../../db/database.js';
import type { OrderRow } from '../../db/schema.js';
import { recordOrderEvent } from './order-events.js';

/**
 * Expires an order whose row the caller has already locked (FOR UPDATE) and verified as
 * pending + overdue. Releases everything the order was holding.
 */
export async function expireLockedOrder(tx: Tx, order: Pick<OrderRow, 'id' | 'customer_id' | 'coupon_id'>): Promise<void> {
  await tx
    .updateTable('orders')
    .set({ payment_status: 'expired', status: 'cancelled', expired_at: sql`now()`, updated_at: sql`now()` })
    .where('id', '=', order.id)
    .execute();

  // Give reserved units back (id order to match the lock order used at creation).
  const items = await tx
    .selectFrom('order_items')
    .select(['product_id', 'reserved_quantity'])
    .where('order_id', '=', order.id)
    .where('reserved_quantity', '>', 0)
    .orderBy('product_id')
    .execute();
  for (const item of items) {
    await tx
      .updateTable('products')
      .set((eb) => ({ in_stock: eb('in_stock', '+', item.reserved_quantity) }))
      .where('id', '=', item.product_id)
      .execute();
  }

  await tx
    .updateTable('customers')
    .set((eb) => ({ abandoned_orders_count: eb('abandoned_orders_count', '+', 1) }))
    .where('id', '=', order.customer_id)
    .execute();

  if (order.coupon_id) {
    await tx
      .updateTable('discount_coupons')
      .set({ reserved_by_order_id: null })
      .where('id', '=', order.coupon_id)
      .where('reserved_by_order_id', '=', order.id)
      .where('redeemed_at', 'is', null)
      .execute();
  }

  await recordOrderEvent(
    tx,
    order.id,
    'order.expired',
    'Payment not received within the payment window. Order expired; reserved stock and coupon released.',
  );
}

/**
 * Runs in the worker, never in a request. Two triggers:
 *  - a delayed job per order, scheduled for its `expires_at` (precise), and
 *  - a once-a-minute cron sweep (safety net if a job is lost or the worker was down).
 * Both are idempotent: the guarded, locked read means an order is expired at most once and a
 * paid order is never expired, regardless of how many workers race.
 */
export class ExpiryService {
  constructor(private readonly db: Db) {}

  async expireIfOverdue(orderId: string): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      const order = await tx
        .selectFrom('orders')
        .select(['id', 'customer_id', 'coupon_id'])
        .where('id', '=', orderId)
        .where('payment_status', '=', 'pending')
        .where('expires_at', '<=', sql<Date>`now()`)
        // If a payment holds the row we wait for it; Postgres then re-checks the WHERE against
        // the committed row, so an order that just got paid is no longer selected.
        .forUpdate()
        .executeTakeFirst();
      if (!order) return false;
      await expireLockedOrder(tx, order);
      return true;
    });
  }

  async expireOverdue(batchSize = 100): Promise<number> {
    let expired = 0;
    // Loop in batches so a backlog (e.g. after downtime) is fully drained.
    for (;;) {
      const due = await this.db
        .selectFrom('orders')
        .select('id')
        .where('payment_status', '=', 'pending')
        .where('expires_at', '<=', sql<Date>`now()`)
        .orderBy('expires_at')
        .limit(batchSize)
        .execute();
      let progressed = 0;
      for (const { id } of due) if (await this.expireIfOverdue(id)) progressed++;
      expired += progressed;
      if (due.length < batchSize || progressed === 0) return expired;
    }
  }
}
