/**
 * Expected business errors. Each has a stable machine-readable `code` the frontend can
 * rely on, and an HTTP status chosen by the kind of failure:
 *  - 400: malformed request
 *  - 404: the thing addressed by the URL doesn't exist
 *  - 409: conflicts with current state (stock taken, order no longer payable, ...)
 *  - 422: well-formed request that breaks a business rule (unknown customer, bad coupon, ...)
 */
export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'CUSTOMER_NOT_FOUND'
  | 'PRODUCT_NOT_FOUND'
  | 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY'
  | 'INSUFFICIENT_STOCK'
  | 'COUPON_NOT_FOUND'
  | 'COUPON_EXPIRED'
  | 'COUPON_ALREADY_USED'
  | 'COUPON_IN_USE'
  | 'COUPON_NOT_APPLICABLE'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_EXPIRED'
  | 'INVALID_ORDER_STATE'
  | 'NOTIFICATION_NOT_FOUND'
  | 'IDEMPOTENCY_KEY_REUSED';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  CUSTOMER_NOT_FOUND: 422,
  PRODUCT_NOT_FOUND: 422,
  PRODUCT_NOT_AVAILABLE_IN_CURRENCY: 422,
  INSUFFICIENT_STOCK: 409,
  COUPON_NOT_FOUND: 422,
  COUPON_EXPIRED: 422,
  COUPON_ALREADY_USED: 422,
  COUPON_IN_USE: 409,
  COUPON_NOT_APPLICABLE: 422,
  ORDER_NOT_FOUND: 404,
  ORDER_EXPIRED: 409,
  INVALID_ORDER_STATE: 409,
  NOTIFICATION_NOT_FOUND: 404,
  IDEMPOTENCY_KEY_REUSED: 422,
};

export class AppError extends Error {
  readonly httpStatus: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
    this.httpStatus = STATUS_BY_CODE[code];
  }
}
