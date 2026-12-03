import { describe, expect, it } from 'vitest';
import { STANDARD_VAT_RATE_BPS, mulDivRoundHalfUp, priceOrder, type PricingLineInput } from '../../src/domain/pricing.js';

const table: PricingLineInput = { productId: 'table', category: 'furniture', unitPriceMinor: 49_900, quantity: 1 };
const headphones: PricingLineInput = { productId: 'hp', category: 'electronics', unitPriceMinor: 14_999, quantity: 2 };
const lamp: PricingLineInput = { productId: 'lamp', category: null, unitPriceMinor: 2_499, quantity: 2 };

describe('priceOrder', () => {
  it('applies the delivery country standard VAT rate to the ex-VAT price', () => {
    const gb = priceOrder([table], STANDARD_VAT_RATE_BPS.GB, null);
    expect(gb).toMatchObject({ subtotalMinor: 49_900, discountMinor: 0, vatMinor: 9_980, totalMinor: 59_880 });

    const ie = priceOrder([table], STANDARD_VAT_RATE_BPS.IE, null);
    expect(ie).toMatchObject({ vatMinor: 11_477, totalMinor: 61_377 });
  });

  it('multiplies unit price by quantity', () => {
    expect(priceOrder([headphones], 0, null).subtotalMinor).toBe(29_998);
  });

  it('applies a whole-order coupon (category null) to every line', () => {
    const r = priceOrder([table, lamp], 2000, { discountPercentage: 10, category: null });
    expect(r.lines.map((l) => l.discountMinor)).toEqual([4_990, 500]); // 499.8 rounds up to 500
  });

  it('applies a category coupon only to lines in that category', () => {
    const r = priceOrder([table, headphones, lamp], 2000, { discountPercentage: 20, category: 'furniture' });
    expect(r.lines.map((l) => l.discountMinor)).toEqual([9_980, 0, 0]);
    expect(r.discountMinor).toBe(9_980);
  });

  it('charges VAT on the discounted price, not the original price', () => {
    const r = priceOrder([table], 2000, { discountPercentage: 20, category: null });
    // net = 49 900 - 9 980 = 39 920; VAT 20% = 7 984
    expect(r).toMatchObject({ discountMinor: 9_980, vatMinor: 7_984, totalMinor: 47_904 });
  });

  it('keeps order totals exactly equal to the sum of the (rounded) lines', () => {
    const r = priceOrder([table, headphones, lamp], 2300, { discountPercentage: 12.5, category: null });
    const sum = (k: 'subtotalMinor' | 'discountMinor' | 'vatMinor' | 'totalMinor') => r.lines.reduce((a, l) => a + l[k], 0);
    expect(r.subtotalMinor).toBe(sum('subtotalMinor'));
    expect(r.discountMinor).toBe(sum('discountMinor'));
    expect(r.vatMinor).toBe(sum('vatMinor'));
    expect(r.totalMinor).toBe(sum('totalMinor'));
    expect(r.totalMinor).toBe(r.subtotalMinor - r.discountMinor + r.vatMinor);
  });

  it('handles a 100% coupon (nothing to pay, no VAT)', () => {
    expect(priceOrder([lamp], 2000, { discountPercentage: 100, category: null })).toMatchObject({ vatMinor: 0, totalMinor: 0 });
  });
});

describe('mulDivRoundHalfUp', () => {
  it('rounds exact halves up', () => {
    expect(mulDivRoundHalfUp(2_499 * 2, 1000, 10_000)).toBe(500); // 499.8
    expect(mulDivRoundHalfUp(5, 1000, 10_000)).toBe(1); // 0.5 -> 1
    expect(mulDivRoundHalfUp(4, 1000, 10_000)).toBe(0); // 0.4 -> 0
  });

  it('is not fooled by binary floating point', () => {
    // 1005 * 0.2 = 201.00000000000003 in JS floats; integer maths gives exactly 201.
    expect(mulDivRoundHalfUp(1005, 2000, 10_000)).toBe(201);
    // 0.125 * 4 = 0.5 exactly -> rounds up; float maths could produce 0.49999...
    expect(mulDivRoundHalfUp(4, 1250, 10_000)).toBe(1);
  });

  it('rejects non-integer money', () => {
    expect(() => mulDivRoundHalfUp(10.5, 2000, 10_000)).toThrow();
  });
});
