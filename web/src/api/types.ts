// API contract types (mirrors server DTOs). In a larger codebase these would be generated
// from an OpenAPI spec or shared via a workspace package.

export type Currency = 'GBP' | 'EUR';
export type Category = 'furniture' | 'electronics' | null;
export type OrderStatus = 'pending' | 'confirmed' | 'cancelled';
export type PaymentStatus = 'pending' | 'paid' | 'expired' | 'refund_pending' | 'refunded';
export type OrderAction = 'pay' | 'refund';

export interface Product {
  id: string;
  name: string;
  shortDescription: string;
  category: Category;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  priceList: { gbpMinor: number | null; eurMinor: number | null };
}

export interface OrderRequest {
  email: string;
  items: { productId: string; quantity: number }[];
  couponCode?: string;
}

export interface Totals {
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface LineItem {
  productId: string;
  name: string;
  unitPriceMinor: number;
  quantity: number;
  backorderedQuantity: number;
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface Quote {
  customer: { name: string; deliveryCountry: string; currency: Currency };
  currency: Currency;
  vatRatePercent: number;
  coupon: { code: string; discountPercentage: number; category: Category } | null;
  items: LineItem[];
  totals: Totals;
}

export interface OrderDetails {
  id: string;
  reference: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  customer: { id: string; name: string; email: string };
  deliveryCountry: 'GB' | 'IE';
  currency: Currency;
  vatRatePercent: number;
  coupon: { code: string; discountPercentage: number; category: Category } | null;
  items: (LineItem & { category: Category })[];
  totals: Totals;
  expiresAt: string;
  paidAt: string | null;
  expiredAt: string | null;
  refundedAt: string | null;
  createdAt: string;
  availableActions: OrderAction[];
  paymentAttempts: { id: string; outcome: 'succeeded' | 'failed'; failureReason: string | null; createdAt: string }[];
  refund: {
    status: 'pending' | 'succeeded' | 'failed';
    amountMinor: number;
    attempts: number;
    lastError: string | null;
    providerReference: string | null;
    createdAt: string;
    completedAt: string | null;
  } | null;
  notifications: {
    id: string;
    type: 'order_confirmation' | 'refund_confirmation';
    recipient: string;
    subject: string;
    body: string;
    status: 'pending' | 'sent' | 'failed';
    attempts: number;
    lastError: string | null;
    sentAt: string | null;
    canRetry: boolean;
  }[];
  events: { type: string; message: string; createdAt: string }[];
  serverTime: string;
}

export interface OrderSummary {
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

export interface DemoCustomer {
  name: string;
  email: string;
  deliveryCountry: string;
  orderCurrency: Currency;
  completedOrdersCount: number;
  abandonedOrdersCount: number;
  coupons: { code: string; discountPercentage: number; category: Category; state: string }[];
}
