import { describe, expect, it } from 'vitest';
import { QUEUES } from '../../src/queue/boss.js';
import { coupon, createOrder, customer, jobs, makeOverdue, pay, stockOf, useTestContext } from '../helpers.js';

const ctx = useTestContext();

/** Alice orders 2 monitors with her whole-order coupon. */
async function aliceOrder(): Promise<string> {
  const res = await createOrder(ctx.app, {
    email: 'alice@example.com',
    items: [{ productId: 'prd_005', quantity: 2 }],
    couponCode: 'WELCOME10',
  });
  expect(res.statusCode).toBe(201);
  return res.json().id;
}

describe('payments', () => {
  it('keeps the order payable after a failed attempt, then confirms it on success', async () => {
    const id = await aliceOrder();

    const failed = await pay(ctx.app, id, 'failure');
    expect(failed.statusCode).toBe(200);
    expect(failed.json()).toMatchObject({ status: 'pending', paymentStatus: 'pending', availableActions: ['pay'] });

    const paid = (await pay(ctx.app, id, 'success')).json();
    expect(paid).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', availableActions: ['refund'] });
    expect(paid.paidAt).not.toBeNull();
    expect(paid.paymentAttempts.map((a: { outcome: string }) => a.outcome)).toEqual(['failed', 'succeeded']);
  });

  it('on success: redeems the coupon, counts a completed order and queues the confirmation email in the same transaction', async () => {
    const id = await aliceOrder();
    await pay(ctx.app, id, 'success');

    expect((await coupon(ctx.db, 'cus_001', 'WELCOME10')).redeemed_at).not.toBeNull();
    expect((await customer(ctx.db, 'alice@example.com')).completed_orders_count).toBe(4);

    const order = (await ctx.app.inject(`/api/orders/${id}`)).json();
    expect(order.notifications).toEqual([
      expect.objectContaining({ type: 'order_confirmation', status: 'pending', recipient: 'alice@example.com' }),
    ]);
    expect(order.notifications[0].body).toContain('27" 4K Monitor');
    const emailJobs = await jobs(ctx.db, QUEUES.emailSend);
    expect(emailJobs.map((j) => j.data)).toEqual([{ notificationId: order.notifications[0].id }]);
    // The email has NOT been sent yet: payment never waits for the email provider.
    expect(ctx.email.sent).toEqual([]);
  });

  it('is idempotent per Idempotency-Key (a retried request is not a second payment)', async () => {
    const id = await aliceOrder();
    await pay(ctx.app, id, 'failure', 'pay-attempt-0001');
    const retried = await pay(ctx.app, id, 'failure', 'pay-attempt-0001');
    expect(retried.statusCode).toBe(200);
    expect(retried.json().paymentAttempts).toHaveLength(1);
  });

  it('rejects paying an order that is already paid', async () => {
    const id = await aliceOrder();
    await pay(ctx.app, id, 'success');
    const again = await pay(ctx.app, id, 'success');
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('INVALID_ORDER_STATE');
  });

  it('accepts exactly one of several concurrent successful payments', async () => {
    const id = await aliceOrder();
    const results = await Promise.all([1, 2, 3].map(() => pay(ctx.app, id, 'success')));
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    expect((await customer(ctx.db, 'alice@example.com')).completed_orders_count).toBe(4);
  });

  it('refuses a payment after the deadline even if the expiry worker has not run yet, and expires the order', async () => {
    const id = await aliceOrder();
    await makeOverdue(ctx.db, id);

    const res = await pay(ctx.app, id, 'success');
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ORDER_EXPIRED');
    const order = (await ctx.app.inject(`/api/orders/${id}`)).json();
    expect(order).toMatchObject({ status: 'cancelled', paymentStatus: 'expired' });
    expect(await stockOf(ctx.db, 'prd_005')).toBe(3);
  });

  it('returns 404 for an unknown order', async () => {
    const res = await pay(ctx.app, '00000000-0000-4000-8000-000000000000', 'success');
    expect(res.statusCode).toBe(404);
  });
});

describe('order expiry (worker side)', () => {
  it('does nothing before the deadline', async () => {
    const id = await aliceOrder();
    expect(await ctx.services.expiry.expireIfOverdue(id)).toBe(false);
    expect((await ctx.app.inject(`/api/orders/${id}`)).json().paymentStatus).toBe('pending');
  });

  it('expires an unpaid order after the deadline and releases stock and coupon', async () => {
    const id = await aliceOrder();
    expect(await stockOf(ctx.db, 'prd_005')).toBe(1);
    await makeOverdue(ctx.db, id);

    expect(await ctx.services.expiry.expireIfOverdue(id)).toBe(true);

    const order = (await ctx.app.inject(`/api/orders/${id}`)).json();
    expect(order).toMatchObject({ status: 'cancelled', paymentStatus: 'expired', availableActions: [] });
    expect(await stockOf(ctx.db, 'prd_005')).toBe(3);
    expect((await coupon(ctx.db, 'cus_001', 'WELCOME10')).reserved_by_order_id).toBeNull();
    expect((await customer(ctx.db, 'alice@example.com')).abandoned_orders_count).toBe(1);
    // The released coupon can be used again.
    expect((await createOrder(ctx.app, { email: 'alice@example.com', items: [{ productId: 'prd_008', quantity: 1 }], couponCode: 'WELCOME10' })).statusCode).toBe(201);
  });

  it('is idempotent: duplicate expiry jobs change nothing the second time', async () => {
    const id = await aliceOrder();
    await makeOverdue(ctx.db, id);
    const results = await Promise.all([1, 2, 3].map(() => ctx.services.expiry.expireIfOverdue(id)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await stockOf(ctx.db, 'prd_005')).toBe(3); // released once, not three times
    expect((await customer(ctx.db, 'alice@example.com')).abandoned_orders_count).toBe(1);
  });

  it('never expires a paid order, even if the delayed job fires late', async () => {
    const id = await aliceOrder();
    await pay(ctx.app, id, 'success');
    await makeOverdue(ctx.db, id);
    expect(await ctx.services.expiry.expireIfOverdue(id)).toBe(false);
    expect((await ctx.app.inject(`/api/orders/${id}`)).json().paymentStatus).toBe('paid');
  });

  it('resolves a payment racing the expiry job to exactly one outcome', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'prd_004', quantity: 1 }] });
      const id = res.json().id;
      await makeOverdue(ctx.db, id);
      await Promise.all([pay(ctx.app, id, 'success'), ctx.services.expiry.expireIfOverdue(id)]);
      const order = (await ctx.app.inject(`/api/orders/${id}`)).json();
      // Deadline passed, so whichever runs first, the order must end up expired and stock released once.
      expect(order.paymentStatus).toBe('expired');
    }
    expect(await stockOf(ctx.db, 'prd_004')).toBe(25);
  });

  it('sweeper catches every overdue order (safety net for lost delayed jobs)', async () => {
    const ids = await Promise.all(
      ['prd_002', 'prd_004', 'prd_012'].map(async (productId) =>
        (await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId, quantity: 1 }] })).json().id as string,
      ),
    );
    await makeOverdue(ctx.db, ids[0]!);
    await makeOverdue(ctx.db, ids[1]!);

    expect(await ctx.services.expiry.expireOverdue()).toBe(2);
    const statuses = await Promise.all(ids.map(async (id) => (await ctx.app.inject(`/api/orders/${id}`)).json().paymentStatus));
    expect(statuses).toEqual(['expired', 'expired', 'pending']);
  });
});
