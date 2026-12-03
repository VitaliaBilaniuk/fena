import type { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Services } from '../container.js';
import { QUEUES, type EmailSendJob, type OrderExpireJob, type RefundProcessJob } from '../queue/boss.js';

/**
 * Maps queues to handlers. Handlers process one job at a time (batchSize 1, the default) and
 * throw to signal "retry later"; pg-boss applies the queue's retry/backoff/dead-letter policy.
 */
export async function registerWorkers(boss: PgBoss, services: Services, logger: Logger): Promise<void> {
  await boss.work<OrderExpireJob>(QUEUES.orderExpire, async ([job]) => {
    if (!job) return;
    const expired = await services.expiry.expireIfOverdue(job.data.orderId);
    logger.info({ orderId: job.data.orderId, expired }, expired ? 'order expired' : 'order no longer pending; nothing to expire');
  });

  await boss.work(QUEUES.ordersExpireOverdue, async () => {
    const count = await services.expiry.expireOverdue();
    if (count > 0) logger.warn({ count }, 'sweeper expired overdue orders (their delayed jobs were missed or late)');
  });
  // Cron is stored in Postgres and de-duplicated, so every worker can safely declare it.
  await boss.schedule(QUEUES.ordersExpireOverdue, '* * * * *');

  await boss.work<EmailSendJob>(QUEUES.emailSend, { localConcurrency: 4 }, async ([job]) => {
    if (!job) return;
    try {
      const result = await services.notifications.deliver(job.data.notificationId);
      logger.info({ notificationId: job.data.notificationId, result }, 'email job done');
    } catch (err) {
      logger.warn({ err, notificationId: job.data.notificationId, retryCount: job.retryCount }, 'email delivery failed; will retry');
      throw err;
    }
  });

  await boss.work<EmailSendJob>(QUEUES.emailSendDead, async ([job]) => {
    if (!job) return;
    logger.error({ notificationId: job.data.notificationId }, 'email dead-lettered after all retries');
    await services.notifications.markFailed(job.data.notificationId);
  });

  await boss.work<RefundProcessJob>(QUEUES.refundProcess, async ([job]) => {
    if (!job) return;
    try {
      const result = await services.refunds.processRefund(job.data.refundId);
      logger.info({ refundId: job.data.refundId, result }, 'refund job done');
    } catch (err) {
      logger.warn({ err, refundId: job.data.refundId, retryCount: job.retryCount }, 'refund attempt failed; will retry');
      throw err;
    }
  });

  await boss.work<RefundProcessJob>(QUEUES.refundProcessDead, async ([job]) => {
    if (!job) return;
    logger.error({ refundId: job.data.refundId }, 'refund dead-lettered after all retries; needs manual attention');
    await services.refunds.markFailed(job.data.refundId);
  });
}
