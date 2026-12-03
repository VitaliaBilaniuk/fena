import { describe, expect, it } from 'vitest';
import { QUEUES } from '../../src/queue/boss.js';
import { coupon, createOrder, customer, jobs, stockOf, useTestContext } from '../helpers.js';

const ctx = useTestContext();

describe('POST /api/orders', () => {
  it('creates a pending order priced in the customer currency with their delivery-country VAT', async () => {
    // Seán: Ireland (23% VAT), pays in EUR
    const res = await createOrder(ctx.app, {
      email: 'sean@example.ie',
      items: [
        { productId: 'prd_004', quantity: 2 }, // headphones €169.99
        { productId: 'prd_010', quantity: 1 }, // linen throw €45.00 (EUR only)
      ],
    });

    expect(res.statusCode).toBe(201);
    const order = res.json();
    expect(order).toMatchObject({
      status: 'pending',
      paymentStatus: 'pending',
      currency: 'EUR',
      deliveryCountry: 'IE',
      vatRatePercent: 23,
      availableActions: ['pay'],
      totals: { subtotalMinor: 38_498, discountMinor: 0, vatMinor: 8_855, totalMinor: 47_353 },
    });
    expect(order.reference).toMatch(/^FEN-\d+$/);
    // 10-minute payment window
    const windowMs = Date.parse(order.expiresAt) - Date.parse(order.createdAt);
    expect(windowMs).toBeGreaterThanOrEqual(599_000);
    expect(windowMs).toBeLessThanOrEqual(601_000);
  });

  it('identifies the customer by email case-insensitively', async () => {
    const res = await createOrder(ctx.app, { email: '  ALICE@Example.COM ', items: [{ productId: 'prd_008', quantity: 1 }] });
    expect(res.statusCode).toBe(201);
    expect(res.json().customer.email).toBe('alice@example.com');
  });

  it('rejects an order for an email with no customer account and creates nothing', async () => {
    const res = await createOrder(ctx.app, { email: 'stranger@example.com', items: [{ productId: 'prd_008', quantity: 1 }] });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('CUSTOMER_NOT_FOUND');
    expect(await stockOf(ctx.db, 'prd_008')).toBe(18);
  });

  it('rejects a product that has no price in the customer currency', async () => {
    const res = await createOrder(ctx.app, { email: 'sean@example.ie', items: [{ productId: 'prd_007', quantity: 1 }] }); // GBP-only hub
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatchObject({ code: 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY', details: { productId: 'prd_007' } });
  });

  it('rejects unknown products and invalid payloads', async () => {
    expect((await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'nope', quantity: 1 }] })).json().error.code).toBe(
      'PRODUCT_NOT_FOUND',
    );
    expect((await createOrder(ctx.app, { email: 'bob@example.com', items: [] })).statusCode).toBe(400);
    expect((await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'prd_008', quantity: 0 }] })).statusCode).toBe(400);
    expect((await createOrder(ctx.app, { email: 'not-an-email', items: [{ productId: 'prd_008', quantity: 1 }] })).statusCode).toBe(400);
  });

  describe('stock', () => {
    it('reserves stock when the order is created', async () => {
      await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'prd_005', quantity: 2 }] });
      expect(await stockOf(ctx.db, 'prd_005')).toBe(1);
    });

    it('rejects quantities above stock when the product cannot be oversold', async () => {
      const res = await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'prd_005', quantity: 4 }] });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { available: 3, requested: 4 } });
      expect(await stockOf(ctx.db, 'prd_005')).toBe(3);
    });

    it('backorders the shortfall when allowSellingWhenOutOfStock is set, without negative stock', async () => {
      // Standing desk: 2 in stock, backorders allowed
      const res = await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'prd_011', quantity: 3 }] });
      expect(res.statusCode).toBe(201);
      expect(res.json().items[0]).toMatchObject({ quantity: 3, backorderedQuantity: 1 });
      expect(await stockOf(ctx.db, 'prd_011')).toBe(0);
    });

    it('merges duplicate lines for the same product before checking stock', async () => {
      const res = await createOrder(ctx.app, {
        email: 'bob@example.com',
        items: [
          { productId: 'prd_005', quantity: 2 },
          { productId: 'prd_005', quantity: 2 },
        ],
      });
      expect(res.json().error.code).toBe('INSUFFICIENT_STOCK');
    });

    it('sells the last unit exactly once under concurrent checkouts', async () => {
      // Ceramic pot: 1 in stock. Five customers hit "Place order" at the same moment.
      const emails = ['alice@example.com', 'bob@example.com', 'emma@example.com', 'alice@example.com', 'bob@example.com'];
      const results = await Promise.all(
        emails.map((email) => createOrder(ctx.app, { email, items: [{ productId: 'prd_009', quantity: 1 }] })),
      );
      const codes = results.map((r) => r.statusCode).sort();
      expect(codes).toEqual([201, 409, 409, 409, 409]);
      expect(await stockOf(ctx.db, 'prd_009')).toBe(0);
    });
  });

  describe('coupons', () => {
    const alice = (couponCode: string, productId = 'prd_001') =>
      createOrder(ctx.app, { email: 'alice@example.com', items: [{ productId, quantity: 1 }], couponCode });

    it('applies a valid coupon (code is case-insensitive) and reserves it', async () => {
      const res = await alice('furniture20');
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({
        coupon: { code: 'FURNITURE20', discountPercentage: 20, category: 'furniture' },
        totals: { discountMinor: 9_980 },
      });
      const c = await coupon(ctx.db, 'cus_001', 'FURNITURE20');
      expect(c.reserved_by_order_id).toBe(res.json().id);
    });

    it('rejects an expired coupon', async () => {
      expect((await alice('SUMMER15')).json().error.code).toBe('COUPON_EXPIRED');
    });

    it("rejects another customer's coupon as not found", async () => {
      expect((await alice('TECH15')).json().error.code).toBe('COUPON_NOT_FOUND'); // Seán's coupon
    });

    it('rejects a category coupon when no item is in that category', async () => {
      const res = await alice('FURNITURE20', 'prd_008'); // desk lamp, no category
      expect(res.statusCode).toBe(422);
      expect(res.json().error.code).toBe('COUPON_NOT_APPLICABLE');
    });

    it('rejects a coupon held by another pending order, and a coupon already used', async () => {
      expect((await alice('WELCOME10')).statusCode).toBe(201);
      expect((await alice('WELCOME10')).json().error.code).toBe('COUPON_IN_USE');

      await ctx.db.updateTable('discount_coupons').set({ redeemed_at: new Date() }).where('code', '=', 'FURNITURE20').execute();
      expect((await alice('FURNITURE20')).json().error.code).toBe('COUPON_ALREADY_USED');
    });

    it('treats the same code owned by different customers independently', async () => {
      expect((await alice('WELCOME10')).statusCode).toBe(201);
      const emma = await createOrder(ctx.app, { email: 'emma@example.com', items: [{ productId: 'prd_008', quantity: 1 }], couponCode: 'WELCOME10' });
      expect(emma.statusCode).toBe(201);
    });

    it('lets only one of two concurrent orders use the same coupon', async () => {
      const [a, b] = await Promise.all([alice('WELCOME10', 'prd_008'), alice('WELCOME10', 'prd_002')]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    });
  });

  describe('idempotency', () => {
    const body = { email: 'bob@example.com', items: [{ productId: 'prd_005', quantity: 1 }] };

    it('returns the original order when the same request is retried with the same key', async () => {
      const first = await createOrder(ctx.app, body, 'checkout-attempt-1');
      const retry = await createOrder(ctx.app, body, 'checkout-attempt-1');
      expect(first.statusCode).toBe(201);
      expect(retry.statusCode).toBe(200);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.json().id).toBe(first.json().id);
      expect(await stockOf(ctx.db, 'prd_005')).toBe(2); // reserved once
    });

    it('creates exactly one order for concurrent duplicate submissions', async () => {
      const results = await Promise.all([1, 2, 3].map(() => createOrder(ctx.app, body, 'double-click-key')));
      expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
      expect(await stockOf(ctx.db, 'prd_005')).toBe(2);
    });

    it('refuses to reuse a key for a different request', async () => {
      await createOrder(ctx.app, body, 'reused-key-123');
      const res = await createOrder(ctx.app, { ...body, items: [{ productId: 'prd_005', quantity: 2 }] }, 'reused-key-123');
      expect(res.statusCode).toBe(422);
      expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });
  });

  it('schedules the expiry job for the exact payment deadline, in the same transaction', async () => {
    const order = (await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'prd_008', quantity: 1 }] })).json();
    const [job] = await jobs(ctx.db, QUEUES.orderExpire);
    expect(job?.data).toEqual({ orderId: order.id });
    expect(job?.start_after.toISOString()).toBe(order.expiresAt);
  });

  it('creates no expiry job when the order is rejected', async () => {
    await createOrder(ctx.app, { email: 'stranger@example.com', items: [{ productId: 'prd_008', quantity: 1 }] });
    expect(await jobs(ctx.db, QUEUES.orderExpire)).toEqual([]);
    expect((await customer(ctx.db, 'bob@example.com')).completed_orders_count).toBe(0);
  });
});

describe('POST /api/orders/quote', () => {
  it('previews prices with the same rules but reserves nothing', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/orders/quote',
      payload: { email: 'aoife@example.ie', items: [{ productId: 'prd_002', quantity: 1 }], couponCode: 'LOYAL12.5' },
    });
    expect(res.statusCode).toBe(200);
    // €219.99, 12.5% off = 27.49875 -> 27.50; VAT 23% on 192.49 = 44.2727 -> 44.27
    expect(res.json().totals).toEqual({ subtotalMinor: 21_999, discountMinor: 2_750, netMinor: 19_249, vatMinor: 4_427, totalMinor: 23_676 });
    expect(await stockOf(ctx.db, 'prd_002')).toBe(12);
    expect((await coupon(ctx.db, 'cus_004', 'LOYAL12.5')).reserved_by_order_id).toBeNull();
  });
});
