export const COUNTRIES = ['GB', 'IE'] as const;
export type Country = (typeof COUNTRIES)[number];

export const CURRENCIES = ['GBP', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const CATEGORIES = ['furniture', 'electronics'] as const;
export type Category = (typeof CATEGORIES)[number];

/** Fulfilment-side lifecycle of the order. */
export type OrderStatus = 'pending' | 'confirmed' | 'cancelled';

/** Money-side lifecycle of the order. */
export type PaymentStatus = 'pending' | 'paid' | 'expired' | 'refund_pending' | 'refunded';

export type RefundStatus = 'pending' | 'succeeded' | 'failed';

export type NotificationType = 'order_confirmation' | 'refund_confirmation';
export type NotificationStatus = 'pending' | 'sent' | 'failed';

export type OrderAction = 'pay' | 'refund';
