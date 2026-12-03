import type { ColumnType, Generated, Insertable, Selectable } from 'kysely';
import type {
  Category,
  Country,
  Currency,
  NotificationStatus,
  NotificationType,
  OrderStatus,
  PaymentStatus,
  RefundStatus,
} from '../domain/types.js';

type Timestamp = ColumnType<Date, Date | string, Date | string>;
/** DB-defaulted timestamp: optional on insert. */
type DefaultTimestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
// pg returns NUMERIC as string to avoid precision loss; we convert explicitly where read.
type Numeric = ColumnType<string, number | string, number | string>;

export interface CustomersTable {
  id: string;
  name: string;
  email: string;
  delivery_country: Country;
  order_currency: Currency;
  completed_orders_count: Generated<number>;
  abandoned_orders_count: Generated<number>;
  created_at: DefaultTimestamp;
}

export interface ProductsTable {
  id: string;
  name: string;
  short_description: string;
  in_stock: number;
  allow_selling_when_out_of_stock: boolean;
  category: Category | null;
  price_gbp_minor: number | null;
  price_eur_minor: number | null;
  created_at: DefaultTimestamp;
}

export interface DiscountCouponsTable {
  id: Generated<string>;
  customer_id: string;
  code: string;
  expired: boolean;
  discount_percentage: Numeric;
  category: Category | null;
  reserved_by_order_id: string | null;
  redeemed_at: NullableTimestamp;
}

export interface OrdersTable {
  id: Generated<string>;
  reference: Generated<string>;
  customer_id: string;
  customer_name: string;
  customer_email: string;
  delivery_country: Country;
  currency: Currency;
  vat_rate_bps: number;
  coupon_id: string | null;
  coupon_code: string | null;
  coupon_discount_percentage: ColumnType<string | null, number | string | null, number | string | null>;
  coupon_category: Category | null;
  subtotal_minor: number;
  discount_minor: number;
  vat_minor: number;
  total_minor: number;
  status: OrderStatus;
  payment_status: PaymentStatus;
  idempotency_key: string | null;
  idempotency_fingerprint: string | null;
  expires_at: Timestamp;
  paid_at: NullableTimestamp;
  expired_at: NullableTimestamp;
  refunded_at: NullableTimestamp;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface OrderItemsTable {
  id: Generated<string>;
  order_id: string;
  product_id: string;
  product_name: string;
  product_category: Category | null;
  unit_price_minor: number;
  quantity: number;
  reserved_quantity: number;
  subtotal_minor: number;
  discount_minor: number;
  vat_minor: number;
  total_minor: number;
}

export interface PaymentAttemptsTable {
  id: Generated<string>;
  order_id: string;
  idempotency_key: string;
  outcome: 'succeeded' | 'failed';
  failure_reason: string | null;
  amount_minor: number;
  created_at: DefaultTimestamp;
}

export interface RefundsTable {
  id: Generated<string>;
  order_id: string;
  amount_minor: number;
  status: RefundStatus;
  attempts: Generated<number>;
  last_error: string | null;
  provider_reference: string | null;
  created_at: DefaultTimestamp;
  completed_at: NullableTimestamp;
}

export interface NotificationsTable {
  id: Generated<string>;
  order_id: string;
  type: NotificationType;
  recipient: string;
  subject: string;
  body: string;
  status: NotificationStatus;
  attempts: Generated<number>;
  last_error: string | null;
  sent_at: NullableTimestamp;
  created_at: DefaultTimestamp;
}

export interface OrderEventsTable {
  id: Generated<string>;
  order_id: string;
  type: string;
  message: string;
  created_at: DefaultTimestamp;
}

export interface Database {
  customers: CustomersTable;
  products: ProductsTable;
  discount_coupons: DiscountCouponsTable;
  orders: OrdersTable;
  order_items: OrderItemsTable;
  payment_attempts: PaymentAttemptsTable;
  refunds: RefundsTable;
  notifications: NotificationsTable;
  order_events: OrderEventsTable;
}

export type OrderRow = Selectable<OrdersTable>;
export type OrderItemRow = Selectable<OrderItemsTable>;
export type ProductRow = Selectable<ProductsTable>;
export type CouponRow = Selectable<DiscountCouponsTable>;
export type CustomerRow = Selectable<CustomersTable>;
export type NotificationRow = Selectable<NotificationsTable>;
export type RefundRow = Selectable<RefundsTable>;
export type NewOrderEvent = Insertable<OrderEventsTable>;
