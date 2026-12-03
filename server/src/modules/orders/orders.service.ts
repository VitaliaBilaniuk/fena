import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Config } from '../../config.js';
import { isUniqueViolation, type Db, type Tx } from '../../db/database.js';
import type { OrderRow } from '../../db/schema.js';
import { AppError } from '../../domain/errors.js';
import { formatMoney } from '../../domain/money.js';
import { QUEUES, type JobQueue, type OrderExpireJob } from '../../queue/boss.js';
import { renderOrderConfirmation } from '../notifications/email-templates.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { expireLockedOrder } from './expiry.service.js';
import { buildOrderDraft, normalizeItems, type OrderDraft, type OrderRequest } from './order-draft.js';
import { recordOrderEvent } from './order-events.js';
import type { OrderDetailsDto, OrderQueries } from './order-queries.js';

export interface QuoteDto {
  customer: { name: string; deliveryCountry: string; currency: string };
  currency: string;
  vatRatePercent: number;
  coupon: { code: string; discountPercentage: number; category: string | null } | null;
  items: {
    productId: string;
    name: string;
    unitPriceMinor: number;
    quantity: number;
    backorderedQuantity: number;
    subtotalMinor: number;
    discountMinor: number;
    vatMinor: number;
    totalMinor: number;
  }[];
  totals: { subtotalMinor: number; discountMinor: number; netMinor: number; vatMinor: number; totalMinor: number };
}

export class OrdersService {
  constructor(
    private readonly db: Db,
    private readonly queue: JobQueue,
    private readonly queries: OrderQueries,
    private readonly notifications: NotificationsService,
    private readonly config: Pick<Config, 'ORDER_PAYMENT_TTL_SECONDS'>,
  ) {}

  /** Read-only price preview for the checkout "review" step. Uses exactly the same rules as create. */
  async quote(request: OrderRequest): Promise<QuoteDto> {
    return toQuoteDto(await buildOrderDraft(this.db, request, { lock: false }));
  }

  /**
   * Creates an order and reserves its stock/coupon atomically.
   *
   * Idempotency: clients send an `Idempotency-Key` header; a retry with the same key (double
   * click, network retry) returns the original order instead of creating a duplicate.
   */
  async createOrder(request: OrderRequest, idempotencyKey?: string): Promise<{ order: OrderDetailsDto; replayed: boolean }> {
    const fingerprint = fingerprintRequest(request);
    if (idempotencyKey) {
      const replay = await this.findIdempotentReplay(idempotencyKey, fingerprint);
      if (replay) return { order: replay, replayed: true };
    }

    let orderId: string;
    try {
      orderId = await this.db.transaction().execute(async (tx) => {
        const draft = await buildOrderDraft(tx, request, { lock: true });
        const order = await this.insertOrder(tx, draft, idempotencyKey ?? null, fingerprint);
        // Delayed job fires when the payment window closes. Enqueued in this transaction, so
        // it exists if and only if the order does.
        const job: OrderExpireJob = { orderId: order.id };
        await this.queue.enqueue(tx, QUEUES.orderExpire, job, { startAfter: order.expires_at });
        return order.id;
      });
    } catch (error) {
      // Two concurrent requests with the same key: the loser hits the unique index.
      if (idempotencyKey && isUniqueViolation(error, 'orders_idempotency_key_key')) {
        const replay = await this.findIdempotentReplay(idempotencyKey, fingerprint);
        if (replay) return { order: replay, replayed: true };
      }
      throw error;
    }
    return { order: await this.queries.getOrder(orderId), replayed: false };
  }

  /**
   * Simulated payment attempt. `outcome` stands in for what a payment provider would report.
   * Idempotent per (order, Idempotency-Key): retrying the same attempt doesn't charge twice.
   */
  async pay(orderId: string, outcome: 'success' | 'failure', idempotencyKey: string = randomUUID()): Promise<OrderDetailsDto> {
    const result = await this.db.transaction().execute(async (tx) => {
      // Lock the order: serialises against concurrent payments, refunds and the expiry job.
      const order = await tx
        .selectFrom('orders')
        .selectAll()
        .select(sql<boolean>`expires_at <= now()`.as('is_overdue'))
        .where('id', '=', orderId)
        .forUpdate()
        .executeTakeFirst();
      if (!order) throw new AppError('ORDER_NOT_FOUND', 'Order not found.');

      const previous = await tx
        .selectFrom('payment_attempts')
        .select('id')
        .where('order_id', '=', orderId)
        .where('idempotency_key', '=', idempotencyKey)
        .executeTakeFirst();
      if (previous) return 'replayed' as const;

      if (order.payment_status !== 'pending') {
        throw new AppError('INVALID_ORDER_STATE', `This order can't be paid because its payment status is "${order.payment_status}".`, {
          paymentStatus: order.payment_status,
        });
      }
      // Never accept a late payment, even if the expiry worker is lagging behind.
      // The DB clock is the single source of truth for time across all instances.
      if (order.is_overdue) {
        await expireLockedOrder(tx, order);
        return 'expired' as const;
      }

      if (outcome === 'failure') {
        await tx
          .insertInto('payment_attempts')
          .values({
            order_id: orderId,
            idempotency_key: idempotencyKey,
            outcome: 'failed',
            failure_reason: 'Card declined (simulated)',
            amount_minor: order.total_minor,
          })
          .execute();
        await recordOrderEvent(tx, orderId, 'payment.failed', 'Payment attempt failed: card declined (simulated). The customer can retry.');
        return 'failed' as const;
      }

      await this.completePayment(tx, order, idempotencyKey);
      return 'paid' as const;
    });

    if (result === 'expired') {
      throw new AppError('ORDER_EXPIRED', 'The payment window for this order has closed. The order has expired.');
    }
    return this.queries.getOrder(orderId);
  }

  private async completePayment(tx: Tx, order: OrderRow, idempotencyKey: string): Promise<void> {
    await tx
      .insertInto('payment_attempts')
      .values({ order_id: order.id, idempotency_key: idempotencyKey, outcome: 'succeeded', amount_minor: order.total_minor })
      .execute();
    await tx
      .updateTable('orders')
      .set({ payment_status: 'paid', status: 'confirmed', paid_at: sql`now()`, updated_at: sql`now()` })
      .where('id', '=', order.id)
      .execute();
    await tx
      .updateTable('customers')
      .set((eb) => ({ completed_orders_count: eb('completed_orders_count', '+', 1) }))
      .where('id', '=', order.customer_id)
      .execute();
    if (order.coupon_id) {
      await tx
        .updateTable('discount_coupons')
        .set({ redeemed_at: sql`now()` })
        .where('id', '=', order.coupon_id)
        .where('reserved_by_order_id', '=', order.id)
        .execute();
    }
    await recordOrderEvent(tx, order.id, 'payment.succeeded', `Payment of ${formatMoney(order.total_minor, order.currency)} succeeded. Order confirmed.`);

    // Outbox: email row + job are committed with the payment; sending happens later in a worker,
    // so email latency or failures can never delay or undo the payment.
    const items = await tx.selectFrom('order_items').selectAll().where('order_id', '=', order.id).orderBy('product_name').execute();
    await this.notifications.enqueueInTx(tx, {
      orderId: order.id,
      type: 'order_confirmation',
      recipient: order.customer_email,
      email: renderOrderConfirmation({
        reference: order.reference,
        customerName: order.customer_name,
        currency: order.currency,
        vatRateBps: order.vat_rate_bps,
        couponCode: order.coupon_code,
        items: items.map((i) => ({
          name: i.product_name,
          quantity: i.quantity,
          unitPriceMinor: i.unit_price_minor,
          totalMinor: i.total_minor,
          backordered: i.quantity - i.reserved_quantity,
        })),
        subtotalMinor: order.subtotal_minor,
        discountMinor: order.discount_minor,
        vatMinor: order.vat_minor,
        totalMinor: order.total_minor,
      }),
    });
  }

  private async insertOrder(tx: Tx, draft: OrderDraft, idempotencyKey: string | null, fingerprint: string): Promise<OrderRow> {
    const { customer, pricing, coupon } = draft;
    const order = await tx
      .insertInto('orders')
      .values({
        customer_id: customer.id,
        customer_name: customer.name,
        customer_email: customer.email,
        delivery_country: customer.delivery_country,
        currency: customer.order_currency,
        vat_rate_bps: draft.vatRateBps,
        coupon_id: coupon?.id ?? null,
        coupon_code: coupon?.code ?? null,
        coupon_discount_percentage: coupon?.discountPercentage ?? null,
        coupon_category: coupon?.category ?? null,
        subtotal_minor: pricing.subtotalMinor,
        discount_minor: pricing.discountMinor,
        vat_minor: pricing.vatMinor,
        total_minor: pricing.totalMinor,
        status: 'pending',
        payment_status: 'pending',
        idempotency_key: idempotencyKey,
        idempotency_fingerprint: idempotencyKey ? fingerprint : null,
        expires_at: sql`now() + make_interval(secs => ${this.config.ORDER_PAYMENT_TTL_SECONDS})`,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await tx
      .insertInto('order_items')
      .values(
        draft.lines.map((line, idx) => {
          const priced = pricing.lines[idx]!;
          return {
            order_id: order.id,
            product_id: line.productId,
            product_name: line.productName,
            product_category: line.category,
            unit_price_minor: line.unitPriceMinor,
            quantity: line.quantity,
            reserved_quantity: line.reservedQuantity,
            subtotal_minor: priced.subtotalMinor,
            discount_minor: priced.discountMinor,
            vat_minor: priced.vatMinor,
            total_minor: priced.totalMinor,
          };
        }),
      )
      .execute();

    // Reserve stock now (rows are already locked by buildOrderDraft) so the customer can't pay
    // for something that sold out while they were on the payment step.
    for (const line of draft.lines) {
      if (line.reservedQuantity === 0) continue;
      await tx
        .updateTable('products')
        .set((eb) => ({ in_stock: eb('in_stock', '-', line.reservedQuantity) }))
        .where('id', '=', line.productId)
        .execute();
    }

    if (coupon) {
      await tx.updateTable('discount_coupons').set({ reserved_by_order_id: order.id }).where('id', '=', coupon.id).execute();
    }

    const backordered = draft.lines.reduce((n, l) => n + (l.quantity - l.reservedQuantity), 0);
    await recordOrderEvent(
      tx,
      order.id,
      'order.created',
      `Order created for ${formatMoney(order.total_minor, order.currency)}. Awaiting payment.` +
        (backordered > 0 ? ` ${backordered} unit(s) on backorder.` : ''),
    );
    return order;
  }

  private async findIdempotentReplay(idempotencyKey: string, fingerprint: string): Promise<OrderDetailsDto | null> {
    const existing = await this.db
      .selectFrom('orders')
      .select(['id', 'idempotency_fingerprint'])
      .where('idempotency_key', '=', idempotencyKey)
      .executeTakeFirst();
    if (!existing) return null;
    if (existing.idempotency_fingerprint !== fingerprint) {
      throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different order request.');
    }
    return this.queries.getOrder(existing.id);
  }
}

/** Stable hash of the meaningful parts of a create request, to detect key reuse with a different body. */
function fingerprintRequest(request: OrderRequest): string {
  const normalized = {
    email: request.email.trim().toLowerCase(),
    items: normalizeItems(request.items).sort((a, b) => a.productId.localeCompare(b.productId)),
    couponCode: request.couponCode?.trim().toUpperCase() || null,
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function toQuoteDto(draft: OrderDraft): QuoteDto {
  const { pricing } = draft;
  return {
    customer: {
      name: draft.customer.name,
      deliveryCountry: draft.customer.delivery_country,
      currency: draft.customer.order_currency,
    },
    currency: draft.customer.order_currency,
    vatRatePercent: draft.vatRateBps / 100,
    coupon: draft.coupon
      ? { code: draft.coupon.code, discountPercentage: draft.coupon.discountPercentage, category: draft.coupon.category }
      : null,
    items: draft.lines.map((line, idx) => {
      const p = pricing.lines[idx]!;
      return {
        productId: line.productId,
        name: line.productName,
        unitPriceMinor: line.unitPriceMinor,
        quantity: line.quantity,
        backorderedQuantity: line.quantity - line.reservedQuantity,
        subtotalMinor: p.subtotalMinor,
        discountMinor: p.discountMinor,
        vatMinor: p.vatMinor,
        totalMinor: p.totalMinor,
      };
    }),
    totals: {
      subtotalMinor: pricing.subtotalMinor,
      discountMinor: pricing.discountMinor,
      netMinor: pricing.subtotalMinor - pricing.discountMinor,
      vatMinor: pricing.vatMinor,
      totalMinor: pricing.totalMinor,
    },
  };
}
