import { PgBoss, fromKysely, type SendOptions } from 'pg-boss';
import type { Executor } from '../db/database.js';

/**
 * Background job queues (backed by pg-boss, i.e. Postgres tables).
 *
 * Why Postgres as the queue: jobs are enqueued in the *same transaction* as the business
 * change that causes them (e.g. "order paid" + "send confirmation email"). Either both
 * commit or neither does, so we can't lose a job or send an email for a rolled-back payment.
 * pg-boss uses SELECT ... FOR UPDATE SKIP LOCKED, so any number of worker instances can
 * consume safely, and it gives us delayed jobs, retries with backoff, dead letters and cron.
 */
export const QUEUES = {
  /** Delayed job fired exactly when an order's payment window closes. */
  orderExpire: 'order-expire',
  /** Cron safety net: expires any overdue orders whose delayed job was missed. */
  ordersExpireOverdue: 'orders-expire-overdue',
  emailSend: 'email-send',
  emailSendDead: 'email-send-dead',
  refundProcess: 'refund-process',
  refundProcessDead: 'refund-process-dead',
} as const;

export interface OrderExpireJob {
  orderId: string;
}
export interface EmailSendJob {
  notificationId: string;
}
export interface RefundProcessJob {
  refundId: string;
}

type QueueDefinition = { name: string } & Parameters<PgBoss['createQueue']>[1];

export const QUEUE_DEFINITIONS: QueueDefinition[] = [
  { name: QUEUES.emailSendDead },
  { name: QUEUES.refundProcessDead },
  { name: QUEUES.orderExpire, retryLimit: 5, retryDelay: 5, retryBackoff: true },
  { name: QUEUES.ordersExpireOverdue, retryLimit: 0, expireInSeconds: 120 },
  {
    name: QUEUES.emailSend,
    // pg-boss delay for retry n is min(600s, 5s * 2^n * (1 + random)): ~5-10s, 10-20s, 20-40s ...
    // capped at 10 minutes. 12 retries span ~61-71 minutes, so a provider outage of up to
    // ~1 hour is absorbed before the job is dead-lettered (and even then it can be re-sent).
    retryLimit: 12,
    retryDelay: 5,
    retryBackoff: true,
    retryDelayMax: 600,
    deadLetter: QUEUES.emailSendDead,
  },
  {
    name: QUEUES.refundProcess,
    retryLimit: 10,
    retryDelay: 5,
    retryBackoff: true,
    retryDelayMax: 600,
    deadLetter: QUEUES.refundProcessDead,
  },
];

export type BossRole = 'producer' | 'worker' | 'migrator';

export function createBoss(connectionString: string, role: BossRole): PgBoss {
  return new PgBoss({
    connectionString,
    max: 4,
    // Schema migrations run once from `npm run db:migrate`, never concurrently on boot.
    migrate: role === 'migrator',
    // API instances only enqueue; maintenance and cron belong to the worker tier.
    supervise: role === 'worker',
    schedule: role === 'worker',
  });
}

export async function ensureQueues(boss: PgBoss): Promise<void> {
  const existing = new Set((await boss.getQueues()).map((q) => q.name));
  for (const { name, ...options } of QUEUE_DEFINITIONS) {
    if (!existing.has(name)) await boss.createQueue(name, options);
    // Re-running migrations applies changed retry policies to existing queues.
    else if (Object.keys(options).length > 0) await boss.updateQueue(name, options);
  }
}

/** Thin wrapper so domain code doesn't depend on pg-boss directly. */
export class JobQueue {
  constructor(private readonly boss: PgBoss) {}

  /** Enqueue a job atomically with the surrounding transaction. */
  async enqueue(tx: Executor, queue: string, data: object, options: Omit<SendOptions, 'db'> = {}): Promise<void> {
    await this.boss.send(queue, data, { ...options, db: fromKysely(tx) });
  }
}
