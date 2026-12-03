import { sql } from 'kysely';
import { pino } from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import { createBoss } from '../../src/queue/boss.js';
import { registerWorkers } from '../../src/worker/register-workers.js';
import { TEST_DATABASE_URL } from '../global-setup.js';
import { createOrder, makeOverdue, pay, useTestContext } from '../helpers.js';

const ctx = useTestContext();

async function eventually<T>(fn: () => Promise<T>, predicate: (v: T) => boolean, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (predicate(value)) return value;
    if (Date.now() > deadline) throw new Error(`condition not met in ${timeoutMs}ms; last value: ${JSON.stringify(value)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * End-to-end through real pg-boss workers: proves the queue wiring (names, retries,
 * delayed jobs) works, not just the handlers in isolation.
 */
describe('worker process wiring', () => {
  const boss = createBoss(TEST_DATABASE_URL, 'worker');
  afterAll(() => boss.stop({ graceful: false, close: true }));

  it('sends the confirmation email after payment, retrying a transient failure', async () => {
    await boss.start();
    await registerWorkers(boss, ctx.services, pino({ level: 'silent' }));

    ctx.email.failNext = 1; // first delivery attempt fails; queue retries after backoff
    const created = await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'prd_004', quantity: 1 }] });
    const id = created.json().id;
    await pay(ctx.app, id, 'success');

    const order = await eventually(
      async () => (await ctx.app.inject(`/api/orders/${id}`)).json(),
      (o) => o.notifications[0]?.status === 'sent',
    );
    expect(order.notifications[0].attempts).toBe(2);
    expect(order.paymentStatus).toBe('paid');
  });

  it('expires an unpaid order via the delayed job without any client activity', async () => {
    const created = await createOrder(ctx.app, { email: 'bob@example.com', items: [{ productId: 'prd_004', quantity: 1 }] });
    const id = created.json().id;
    // Pull the deadline (and the already-scheduled job) into the past to avoid waiting 10 minutes.
    await makeOverdue(ctx.db, id);
    await sql`UPDATE pgboss.job SET start_after = now() WHERE name = 'order-expire' AND data->>'orderId' = ${id}`.execute(ctx.db);

    const order = await eventually(
      async () => (await ctx.app.inject(`/api/orders/${id}`)).json(),
      (o) => o.paymentStatus === 'expired',
    );
    expect(order.status).toBe('cancelled');
  });
});
