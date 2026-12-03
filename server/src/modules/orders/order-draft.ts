import type { Executor } from '../../db/database.js';
import type { CouponRow, CustomerRow } from '../../db/schema.js';
import { AppError } from '../../domain/errors.js';
import {
  STANDARD_VAT_RATE_BPS,
  couponAppliesTo,
  priceFor,
  priceOrder,
  type PricedOrder,
  type PricingCoupon,
} from '../../domain/pricing.js';
import type { Category } from '../../domain/types.js';

export interface OrderRequest {
  email: string;
  items: { productId: string; quantity: number }[];
  couponCode?: string | null | undefined;
}

export interface DraftLine {
  productId: string;
  productName: string;
  category: Category | null;
  unitPriceMinor: number;
  quantity: number;
  /** Units taken from stock now; the remainder (quantity - reserved) is backordered. */
  reservedQuantity: number;
}

export interface OrderDraft {
  customer: CustomerRow;
  lines: DraftLine[];
  coupon: (PricingCoupon & { id: string; code: string }) | null;
  vatRateBps: number;
  pricing: PricedOrder;
}

/** Same product listed twice → one line with the summed quantity. Keeps first-seen order. */
export function normalizeItems(items: OrderRequest['items']): OrderRequest['items'] {
  const merged = new Map<string, number>();
  for (const { productId, quantity } of items) merged.set(productId, (merged.get(productId) ?? 0) + quantity);
  return [...merged].map(([productId, quantity]) => ({ productId, quantity }));
}

/**
 * Validates an order request against current data and prices it.
 *
 * Used by both the quote (read-only preview) and order creation. With `lock: true` (inside the
 * create transaction) product and coupon rows are locked FOR UPDATE, so stock and coupon checks
 * stay true until we commit — two customers can't both buy the last unit or use the same coupon.
 * Products are locked in id order so concurrent orders can't deadlock on each other.
 */
export async function buildOrderDraft(ex: Executor, request: OrderRequest, { lock }: { lock: boolean }): Promise<OrderDraft> {
  const items = normalizeItems(request.items);

  const customer = await ex
    .selectFrom('customers')
    .selectAll()
    .where((eb) => eb(eb.fn('lower', ['email']), '=', request.email.trim().toLowerCase()))
    .executeTakeFirst();
  if (!customer) {
    throw new AppError('CUSTOMER_NOT_FOUND', 'No customer account exists for this email address.');
  }
  const currency = customer.order_currency;

  let productQuery = ex
    .selectFrom('products')
    .selectAll()
    .where(
      'id',
      'in',
      items.map((i) => i.productId),
    )
    .orderBy('id');
  if (lock) productQuery = productQuery.forUpdate();
  const products = new Map((await productQuery.execute()).map((p) => [p.id, p]));

  const lines: DraftLine[] = items.map(({ productId, quantity }) => {
    const product = products.get(productId);
    if (!product) {
      throw new AppError('PRODUCT_NOT_FOUND', `Product ${productId} does not exist.`, { productId });
    }
    const unitPriceMinor = priceFor({ gbpMinor: product.price_gbp_minor, eurMinor: product.price_eur_minor }, currency);
    if (unitPriceMinor === null) {
      throw new AppError(
        'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
        `"${product.name}" is not sold in ${currency}, the currency of this customer's account.`,
        { productId, currency },
      );
    }
    if (product.in_stock < quantity && !product.allow_selling_when_out_of_stock) {
      throw new AppError(
        'INSUFFICIENT_STOCK',
        product.in_stock === 0
          ? `"${product.name}" is out of stock.`
          : `Only ${product.in_stock} of "${product.name}" left in stock.`,
        { productId, available: product.in_stock, requested: quantity },
      );
    }
    return {
      productId,
      productName: product.name,
      category: product.category,
      unitPriceMinor,
      quantity,
      reservedQuantity: Math.min(quantity, product.in_stock),
    };
  });

  const coupon = request.couponCode?.trim()
    ? await resolveCoupon(ex, customer, request.couponCode.trim(), lines, lock)
    : null;

  const vatRateBps = STANDARD_VAT_RATE_BPS[customer.delivery_country];
  const pricing = priceOrder(lines, vatRateBps, coupon);
  return { customer, lines, coupon, vatRateBps, pricing };
}

async function resolveCoupon(
  ex: Executor,
  customer: CustomerRow,
  code: string,
  lines: DraftLine[],
  lock: boolean,
): Promise<OrderDraft['coupon']> {
  let query = ex
    .selectFrom('discount_coupons')
    .selectAll()
    .where('customer_id', '=', customer.id)
    .where((eb) => eb(eb.fn('upper', ['code']), '=', code.toUpperCase()));
  if (lock) query = query.forUpdate();
  const row: CouponRow | undefined = await query.executeTakeFirst();

  // Coupons belong to a customer: another customer's code is reported as "not found".
  if (!row) throw new AppError('COUPON_NOT_FOUND', `Coupon "${code}" is not valid for this customer.`);
  if (row.expired) throw new AppError('COUPON_EXPIRED', `Coupon "${row.code}" has expired.`);
  if (row.redeemed_at) throw new AppError('COUPON_ALREADY_USED', `Coupon "${row.code}" has already been used.`);
  if (row.reserved_by_order_id) {
    throw new AppError(
      'COUPON_IN_USE',
      `Coupon "${row.code}" is already applied to another order awaiting payment. Pay for that order, or wait for it to expire.`,
      { orderId: row.reserved_by_order_id },
    );
  }

  const coupon = { id: row.id, code: row.code, discountPercentage: Number(row.discount_percentage), category: row.category };
  if (!lines.some((l) => couponAppliesTo(coupon, l.category))) {
    throw new AppError('COUPON_NOT_APPLICABLE', `Coupon "${row.code}" only applies to ${row.category} products.`, {
      category: row.category,
    });
  }
  return coupon;
}
