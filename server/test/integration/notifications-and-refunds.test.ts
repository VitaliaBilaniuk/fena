import { describe, expect, it } from 'vitest';
import { QUEUES } from '../../src/queue/boss.js';
import { createOrder, jobs, pay, useTestContext } from '../helpers.js';

const ctx = useTestContext();

async function paidOrder(): Promise<{ id: string; notificationId: string }> {
  const created = await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'prd_004', quantity: 1 }] });
  const order = (await pay(ctx.app, created.json().id, 'success')).json();
  return { id: order.id, notificationId: order.notifications[0].id };
}

const getOrder = async (id: string) => (await ctx.app.inject(`/api/orders/${id}`)).json();

describe('order confirmation email', () => {
  it('delivers the email with the notification id as the provider idempotency key', async () => {
    const { id, notificationId } = await paidOrder();
    expect(await ctx.services.notifications.deliver(notificationId)).toBe('sent');

    expect(ctx.email.sent).toEqual([
      expect.objectContaining({ idempotencyKey: notificationId, to: 'bob@example.com', subject: expect.stringMatching(/^Order confirmed: FEN-/) }),
    ]);
    expect((await getOrder(id)).notifications[0]).toMatchObject({ status: 'sent', attempts: 1 });
  });

  it('a provider failure is recorded and rethrown for retry, without touching the paid order', async () => {
    const { id, notificationId } = await paidOrder();
    ctx.email.failNext = 2;

    await expect(ctx.services.notifications.deliver(notificationId)).rejects.toThrow('provider down');
    await expect(ctx.services.notifications.deliver(notificationId)).rejects.toThrow('provider down');
    let order = await getOrder(id);
    expect(order).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect(order.notifications[0]).toMatchObject({ status: 'pending', attempts: 2, lastError: 'provider down' });

    await ctx.services.notifications.deliver(notificationId); // third try (queue retry) succeeds
    order = await getOrder(id);
    expect(order.notifications[0]).toMatchObject({ status: 'sent', attempts: 3, lastError: null });
  });

  it('is idempotent: a duplicate job for an already-sent email sends nothing', async () => {
    const { notificationId } = await paidOrder();
    await ctx.services.notifications.deliver(notificationId);
    expect(await ctx.services.notifications.deliver(notificationId)).toBe('skipped');
    expect(ctx.email.sent).toHaveLength(1);
  });

  it('after retries are exhausted it is flagged failed (not lost) and can be re-sent', async () => {
    const { id, notificationId } = await paidOrder();
    await ctx.services.notifications.markFailed(notificationId); // dead-letter handler
    expect((await getOrder(id)).notifications[0]).toMatchObject({ status: 'failed', canRetry: true });

    const res = await ctx.app.inject({ method: 'POST', url: `/api/orders/${id}/notifications/${notificationId}/retry` });
    expect(res.statusCode).toBe(202);
    expect(res.json().notifications[0].status).toBe('pending');
    expect((await jobs(ctx.db, QUEUES.emailSend)).filter((j) => j.data.notificationId === notificationId)).toHaveLength(2);
  });

  it('only failed notifications can be manually retried', async () => {
    const { id, notificationId } = await paidOrder();
    const res = await ctx.app.inject({ method: 'POST', url: `/api/orders/${id}/notifications/${notificationId}/retry` });
    expect(res.statusCode).toBe(409);
  });
});

describe('refunds', () => {
  const requestRefund = (id: string) => ctx.app.inject({ method: 'POST', url: `/api/orders/${id}/refund` });

  it('only paid orders can be refunded', async () => {
    const created = await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'prd_004', quantity: 1 }] });
    const res = await requestRefund(created.json().id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('INVALID_ORDER_STATE');
  });

  it('accepts the request immediately and processes it asynchronously', async () => {
    const { id } = await paidOrder();
    const res = await requestRefund(id);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ paymentStatus: 'refund_pending', availableActions: [], refund: { status: 'pending', amountMinor: 17_999 } });
    expect(ctx.refundProvider.calls).toEqual([]); // provider not called inside the request

    const [job] = await jobs(ctx.db, QUEUES.refundProcess);
    expect(await ctx.services.refunds.processRefund(job!.data.refundId!)).toBe('succeeded');

    const order = await getOrder(id);
    expect(order).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded', refund: { status: 'succeeded', providerReference: 're_test_1' } });
    expect(order.notifications.map((n: { type: string }) => n.type)).toEqual(['order_confirmation', 'refund_confirmation']);
  });

  it('a repeated refund request does not create a second refund', async () => {
    const { id } = await paidOrder();
    await requestRefund(id);
    const again = await requestRefund(id);
    expect(again.statusCode).toBe(202);
    expect(await jobs(ctx.db, QUEUES.refundProcess)).toHaveLength(1);
  });

  it('retries provider failures using our refund id as the idempotency key', async () => {
    const { id } = await paidOrder();
    await requestRefund(id);
    const [job] = await jobs(ctx.db, QUEUES.refundProcess);
    const refundId = job!.data.refundId!;

    ctx.refundProvider.failNext = 1;
    await expect(ctx.services.refunds.processRefund(refundId)).rejects.toThrow('psp down');
    expect((await getOrder(id)).refund).toMatchObject({ status: 'pending', attempts: 1, lastError: 'psp down' });

    await ctx.services.refunds.processRefund(refundId);
    expect((await getOrder(id)).paymentStatus).toBe('refunded');
    expect(ctx.refundProvider.calls.map((c) => c.idempotencyKey)).toEqual([refundId, refundId]);
    // Duplicate job after success: no third provider call.
    expect(await ctx.services.refunds.processRefund(refundId)).toBe('skipped');
    expect(ctx.refundProvider.calls).toHaveLength(2);
  });

  it('a refund that keeps failing is flagged for manual attention', async () => {
    const { id } = await paidOrder();
    await requestRefund(id);
    const [job] = await jobs(ctx.db, QUEUES.refundProcess);
    await ctx.services.refunds.markFailed(job!.data.refundId!);
    const order = await getOrder(id);
    expect(order.refund.status).toBe('failed');
    expect(order.events.at(-1).type).toBe('refund.failed');
  });
});

describe('GET /api/orders', () => {
  it('lists newest first, filters by email and paginates without gaps or duplicates', async () => {
    const created: string[] = [];
    for (const email of ['bob@example.com', 'alice@example.com', 'bob@example.com', 'bob@example.com']) {
      created.push((await createOrder(ctx.app, { email, items: [{ productId: 'prd_008', quantity: 1 }] })).json().id);
    }
    const bobs = created.filter((_, i) => i !== 1).reverse();

    const page1 = (await ctx.app.inject('/api/orders?email=BOB@example.com&limit=2')).json();
    expect(page1.orders.map((o: { id: string }) => o.id)).toEqual(bobs.slice(0, 2));
    const page2 = (await ctx.app.inject(`/api/orders?email=bob@example.com&limit=2&cursor=${page1.nextCursor}`)).json();
    expect(page2.orders.map((o: { id: string }) => o.id)).toEqual(bobs.slice(2));
    expect(page2.nextCursor).toBeNull();
  });

  it('rejects a malformed cursor with 400', async () => {
    expect((await ctx.app.inject('/api/orders?cursor=garbage')).statusCode).toBe(400);
  });
});
