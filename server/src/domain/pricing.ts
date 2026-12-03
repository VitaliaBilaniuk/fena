import type { Category, Country, Currency } from './types.js';

/**
 * Standard VAT rates in basis points (1% = 100 bps).
 * Assumption: every product is charged the standard rate of the delivery country (per spec).
 * In production rates would live in config/DB with effective dates, as they change over time.
 */
export const STANDARD_VAT_RATE_BPS: Record<Country, number> = {
  GB: 2000, // UK standard rate 20%
  IE: 2300, // Ireland standard rate 23%
};

export function priceFor(prices: { gbpMinor: number | null; eurMinor: number | null }, currency: Currency): number | null {
  return currency === 'GBP' ? prices.gbpMinor : prices.eurMinor;
}

/**
 * round(amount * numerator / denominator) with half-up rounding, in exact integer arithmetic.
 * Floating point (e.g. 1005 * 0.2 = 201.00000000000003) must never decide a rounding direction.
 */
export function mulDivRoundHalfUp(amount: number, numerator: number, denominator: number): number {
  if (!Number.isInteger(amount) || !Number.isInteger(numerator) || amount < 0 || numerator < 0) {
    throw new Error('mulDivRoundHalfUp expects non-negative integers');
  }
  const a = BigInt(amount) * BigInt(numerator);
  const d = BigInt(denominator);
  return Number((a * 2n + d) / (2n * d));
}

/** 12.5% -> 1250 bps. Coupons are stored as NUMERIC(5,2) so this is exact. */
export function percentToBps(percentage: number): number {
  return Math.round(percentage * 100);
}

export interface PricingLineInput {
  productId: string;
  category: Category | null;
  unitPriceMinor: number;
  quantity: number;
}

export interface PricingCoupon {
  discountPercentage: number;
  /** null = applies to every product. */
  category: Category | null;
}

export interface PricedLine extends PricingLineInput {
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface PricedOrder {
  lines: PricedLine[];
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export function couponAppliesTo(coupon: PricingCoupon, category: Category | null): boolean {
  return coupon.category === null || coupon.category === category;
}

/**
 * Prices an order.
 *
 * Order of operations (per line, then summed):
 *   subtotal = unit price (ex VAT) * quantity
 *   discount = subtotal * coupon %         (only lines in the coupon's category)
 *   VAT      = (subtotal - discount) * VAT rate   -> VAT is charged on the discounted price
 *   total    = subtotal - discount + VAT
 *
 * Rounding happens per line so each line on the invoice/email adds up exactly and the
 * order totals are the sum of the lines (no "missing penny" between lines and total).
 */
export function priceOrder(lines: PricingLineInput[], vatRateBps: number, coupon: PricingCoupon | null): PricedOrder {
  const couponBps = coupon ? percentToBps(coupon.discountPercentage) : 0;

  const priced = lines.map((line): PricedLine => {
    const subtotalMinor = line.unitPriceMinor * line.quantity;
    const discountMinor =
      coupon && couponAppliesTo(coupon, line.category) ? mulDivRoundHalfUp(subtotalMinor, couponBps, 10_000) : 0;
    const netMinor = subtotalMinor - discountMinor;
    const vatMinor = mulDivRoundHalfUp(netMinor, vatRateBps, 10_000);
    return { ...line, subtotalMinor, discountMinor, vatMinor, totalMinor: netMinor + vatMinor };
  });

  const sum = (key: 'subtotalMinor' | 'discountMinor' | 'vatMinor' | 'totalMinor') =>
    priced.reduce((acc, l) => acc + l[key], 0);

  return {
    lines: priced,
    subtotalMinor: sum('subtotalMinor'),
    discountMinor: sum('discountMinor'),
    vatMinor: sum('vatMinor'),
    totalMinor: sum('totalMinor'),
  };
}
