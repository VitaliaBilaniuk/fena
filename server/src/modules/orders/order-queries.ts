import { sql } from 'kysely';
import type { Db } from '../../db/database.js';
import { AppError } from '../../domain/errors.js';
import { availableActions } from '../../domain/order-lifecycle.js';
import type {
  Category,
  Country,
  Currency,
  NotificationStatus,
  NotificationType,
  OrderAction,
  OrderStatus,
  PaymentStatus,
  RefundStatus,
} from '../../domain/types.js';

export interface OrderDetailsDto {
  id: string;
  reference: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  customer: { id: string; name: string; email: string };
  deliveryCountry: Country;
  currency: Currency;
  vatRatePercent: number;
  coupon: { code: string; discountPercentage: number; category: Category | null } | null;
  items: {
    productId: string;
    name: string;
    category: Category | null;
    unitPriceMinor: number;
    quantity: number;
    backorderedQuantity: number;
    subtotalMinor: number;
    discountMinor: number;
    vatMinor: number;
    totalMinor: number;
  }[];
  totals: { subtotalMinor: number; discountMinor: number; netMinor: number; vatMinor: number; totalMinor: number };
  expiresAt: string;
  paidAt: string | null;
  expiredAt: string | null;
  refundedAt: string | null;
  createdAt: string;
  availableActions: OrderAction[];
  paymentAttempts: { id: string; outcome: 'succeeded' | 'failed'; failureReason: string | null; createdAt: string }[];
  refund: {
    status: RefundStatus;
    amountMinor: number;
    attempts: number;
    lastError: string | null;
    providerReference: string | null;
    createdAt: string;
    completedAt: string | null;
  } | null;
  notifications: {
    id: string;
    type: NotificationType;
    recipient: string;
    subject: string;
    body: string;
    status: NotificationStatus;
    attempts: number;
    lastError: string | null;
    sentAt: string | null;
    canRetry: boolean;
  }[];
  events: { type: string; message: string; createdAt: string }[];
  /** Server time, so the UI countdown doesn't depend on the browser's clock. */
  serverTime: string;
}

export interface OrderSummaryDto {
  id: string;
  reference: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  customerName: string;
  customerEmail: string;
  currency: Currency;
  totalMinor: number;
  itemCount: number;
  createdAt: string;
  expiresAt: string;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export class OrderQueries {
  constructor(private readonly db: Db) {}

  async getOrder(orderId: string): Promise<OrderDetailsDto> {
    const order = await this.db.selectFrom('orders').selectAll().where('id', '=', orderId).executeTakeFirst();
    if (!order) throw new AppError('ORDER_NOT_FOUND', 'Order not found.');

    const [items, attempts, refund, notifications, events, { now }] = await Promise.all([
      this.db.selectFrom('order_items').selectAll().where('order_id', '=', orderId).orderBy('product_name').execute(),
      this.db.selectFrom('payment_attempts').selectAll().where('order_id', '=', orderId).orderBy('created_at').execute(),
      this.db.selectFrom('refunds').selectAll().where('order_id', '=', orderId).executeTakeFirst(),
      this.db.selectFrom('notifications').selectAll().where('order_id', '=', orderId).orderBy('created_at').execute(),
      this.db.selectFrom('order_events').selectAll().where('order_id', '=', orderId).orderBy('id').execute(),
      sql<{ now: Date }>`select now() as now`.execute(this.db).then((r) => r.rows[0]!),
    ]);

    return {
      id: order.id,
      reference: order.reference,
      status: order.status,
      paymentStatus: order.payment_status,
      customer: { id: order.customer_id, name: order.customer_name, email: order.customer_email },
      deliveryCountry: order.delivery_country,
      currency: order.currency,
      vatRatePercent: order.vat_rate_bps / 100,
      coupon: order.coupon_code
        ? {
            code: order.coupon_code,
            discountPercentage: Number(order.coupon_discount_percentage),
            category: order.coupon_category,
          }
        : null,
      items: items.map((i) => ({
        productId: i.product_id,
        name: i.product_name,
        category: i.product_category,
        unitPriceMinor: i.unit_price_minor,
        quantity: i.quantity,
        backorderedQuantity: i.quantity - i.reserved_quantity,
        subtotalMinor: i.subtotal_minor,
        discountMinor: i.discount_minor,
        vatMinor: i.vat_minor,
        totalMinor: i.total_minor,
      })),
      totals: {
        subtotalMinor: order.subtotal_minor,
        discountMinor: order.discount_minor,
        netMinor: order.subtotal_minor - order.discount_minor,
        vatMinor: order.vat_minor,
        totalMinor: order.total_minor,
      },
      expiresAt: order.expires_at.toISOString(),
      paidAt: iso(order.paid_at),
      expiredAt: iso(order.expired_at),
      refundedAt: iso(order.refunded_at),
      createdAt: order.created_at.toISOString(),
      availableActions: availableActions({ paymentStatus: order.payment_status, expiresAt: order.expires_at }, now),
      paymentAttempts: attempts.map((a) => ({
        id: a.id,
        outcome: a.outcome,
        failureReason: a.failure_reason,
        createdAt: a.created_at.toISOString(),
      })),
      refund: refund
        ? {
            status: refund.status,
            amountMinor: refund.amount_minor,
            attempts: refund.attempts,
            lastError: refund.last_error,
            providerReference: refund.provider_reference,
            createdAt: refund.created_at.toISOString(),
            completedAt: iso(refund.completed_at),
          }
        : null,
      notifications: notifications.map((n) => ({
        id: n.id,
        type: n.type,
        recipient: n.recipient,
        subject: n.subject,
        body: n.body,
        status: n.status,
        attempts: n.attempts,
        lastError: n.last_error,
        sentAt: iso(n.sent_at),
        canRetry: n.status === 'failed',
      })),
      events: events.map((e) => ({ type: e.type, message: e.message, createdAt: e.created_at.toISOString() })),
      serverTime: now.toISOString(),
    };
  }

  /**
   * Newest first, keyset-paginated on (created_at, id) so pages stay stable while new orders
   * arrive (OFFSET pagination would skip/duplicate rows).
   */
  async listOrders(params: {
    email?: string | undefined;
    paymentStatus?: PaymentStatus | undefined;
    limit: number;
    cursor?: string | undefined;
  }): Promise<{ orders: OrderSummaryDto[]; nextCursor: string | null }> {
    let query = this.db
      .selectFrom('orders')
      .select([
        'orders.id',
        'orders.reference',
        'orders.status',
        'orders.payment_status',
        'orders.customer_name',
        'orders.customer_email',
        'orders.currency',
        'orders.total_minor',
        'orders.created_at',
        'orders.expires_at',
        // Exact (microsecond) timestamp for the cursor; JS Date would truncate to milliseconds.
        sql<string>`orders.created_at::text`.as('cursor_created_at'),
        (eb) =>
          eb
            .selectFrom('order_items')
            .select((eb2) => eb2.fn.coalesce(eb2.fn.sum<number>('quantity'), eb2.lit(0)).as('n'))
            .whereRef('order_items.order_id', '=', 'orders.id')
            .as('item_count'),
      ])
      .orderBy('orders.created_at', 'desc')
      .orderBy('orders.id', 'desc')
      .limit(params.limit + 1);

    if (params.email?.trim()) {
      query = query.where((eb) => eb(eb.fn('lower', ['orders.customer_email']), '=', params.email!.trim().toLowerCase()));
    }
    if (params.paymentStatus) query = query.where('orders.payment_status', '=', params.paymentStatus);
    if (params.cursor) {
      const { createdAt, id } = decodeCursor(params.cursor);
      // Row-value comparison: "strictly older than the last row of the previous page".
      query = query.where(sql<boolean>`(orders.created_at, orders.id) < (${createdAt}::timestamptz, ${id}::uuid)`);
    }

    const rows = await query.execute();
    const page = rows.slice(0, params.limit);
    const last = page.at(-1);
    return {
      orders: page.map((o) => ({
        id: o.id,
        reference: o.reference,
        status: o.status,
        paymentStatus: o.payment_status,
        customerName: o.customer_name,
        customerEmail: o.customer_email,
        currency: o.currency,
        totalMinor: o.total_minor,
        itemCount: Number(o.item_count ?? 0),
        createdAt: o.created_at.toISOString(),
        expiresAt: o.expires_at.toISOString(),
      })),
      nextCursor: rows.length > params.limit && last ? encodeCursor(last.cursor_created_at, last.id) : null,
    };
  }
}

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id })).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { createdAt: string; id: string };
    if (
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.id !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}[ T][\d:.]+([+-]\d{2}(:?\d{2})?|Z)?$/.test(parsed.createdAt) ||
      !/^[0-9a-f-]{36}$/i.test(parsed.id)
    ) {
      throw new Error('bad cursor');
    }
    return parsed;
  } catch {
    throw new AppError('VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
}
