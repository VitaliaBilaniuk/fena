import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterAll, beforeEach } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { createServices, type Services } from '../src/container.js';
import { createDb, type Db } from '../src/db/database.js';
import { seed } from '../src/db/seed.js';
import { createBoss } from '../src/queue/boss.js';
import { TransientProviderError, type EmailSender, type OutgoingEmail } from '../src/simulators/email-sender.js';
import type { RefundProvider, RefundRequest } from '../src/simulators/refund-provider.js';
import { TEST_DATABASE_URL } from './global-setup.js';

/** Deterministic email provider: fails the next N sends, records the rest. */
export class FakeEmailSender implements EmailSender {
  failNext = 0;
  sent: OutgoingEmail[] = [];
  async send(email: OutgoingEmail): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new TransientProviderError('provider down');
    }
    this.sent.push(email);
  }
}

export class FakeRefundProvider implements RefundProvider {
  failNext = 0;
  calls: RefundRequest[] = [];
  async refund(request: RefundRequest): Promise<{ providerReference: string }> {
    this.calls.push(request);
    if (this.failNext > 0) {
      this.failNext--;
      throw new TransientProviderError('psp down');
    }
    return { providerReference: `re_test_${this.calls.length}` };
  }
}

export interface TestContext {
  db: Db;
  app: FastifyInstance;
  services: Services;
  config: Config;
  email: FakeEmailSender;
  refundProvider: FakeRefundProvider;
}

/**
 * Real Postgres + real pg-boss (producer) + the real HTTP app, with fake external providers.
 * Registers hooks that reset data before each test.
 */
export function useTestContext(): TestContext {
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DATABASE_URL, LOG_LEVEL: 'silent' });
  const db = createDb(config.DATABASE_URL, { max: 20 });
  const boss = createBoss(config.DATABASE_URL, 'producer');
  const email = new FakeEmailSender();
  const refundProvider = new FakeRefundProvider();
  const services = createServices({ db, boss, config, logger: pino({ level: 'silent' }) }, { emailSender: email, refundProvider });
  const ctx = { db, services, config, email, refundProvider } as TestContext;
  let started = false;

  beforeEach(async () => {
    if (!started) {
      await boss.start();
      ctx.app = await buildApp({ db, services, config });
      started = true;
    }
    await seed(db, { reset: true });
    await sql`DELETE FROM pgboss.job`.execute(db);
    email.failNext = 0;
    email.sent = [];
    refundProvider.failNext = 0;
    refundProvider.calls = [];
  });

  afterAll(async () => {
    await ctx.app?.close();
    await boss.stop({ graceful: false, close: true });
    await db.destroy();
  });

  return ctx;
}

export async function createOrder(
  app: FastifyInstance,
  body: { email: string; items: { productId: string; quantity: number }[]; couponCode?: string },
  idempotencyKey?: string,
) {
  return app.inject({
    method: 'POST',
    url: '/api/orders',
    payload: body,
    headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
  });
}

export async function pay(app: FastifyInstance, orderId: string, outcome: 'success' | 'failure', idempotencyKey?: string) {
  return app.inject({
    method: 'POST',
    url: `/api/orders/${orderId}/payments`,
    payload: { outcome },
    headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
  });
}

/** Moves an order's payment deadline into the past (instead of waiting 10 minutes). */
export async function makeOverdue(db: Db, orderId: string): Promise<void> {
  await db.updateTable('orders').set({ expires_at: sql`now() - interval '1 second'` }).where('id', '=', orderId).execute();
}

export async function stockOf(db: Db, productId: string): Promise<number> {
  const p = await db.selectFrom('products').select('in_stock').where('id', '=', productId).executeTakeFirstOrThrow();
  return p.in_stock;
}

export async function jobs(db: Db, queue: string): Promise<{ data: Record<string, string>; start_after: Date; state: string }[]> {
  const result = await sql<{ data: Record<string, string>; start_after: Date; state: string }>`
    SELECT data, start_after, state FROM pgboss.job WHERE name = ${queue} ORDER BY created_on
  `.execute(db);
  return result.rows;
}

export async function customer(db: Db, email: string) {
  return db.selectFrom('customers').selectAll().where('email', '=', email).executeTakeFirstOrThrow();
}

export async function coupon(db: Db, customerId: string, code: string) {
  return db
    .selectFrom('discount_coupons')
    .selectAll()
    .where('customer_id', '=', customerId)
    .where('code', '=', code)
    .executeTakeFirstOrThrow();
}
