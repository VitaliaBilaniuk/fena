import { pino } from 'pino';
import { loadConfig } from '../config.js';
import { createServices } from '../container.js';
import { createDb } from '../db/database.js';
import { createBoss } from '../queue/boss.js';
import { registerWorkers } from './register-workers.js';

/**
 * Worker process: runs everything that must happen independently of HTTP requests
 * (order expiry, emails, refunds). Run as many replicas as needed; pg-boss hands each job to
 * exactly one of them (SKIP LOCKED) and cron schedules are de-duplicated across instances.
 */
const config = loadConfig();
const logger = pino({ level: config.LOG_LEVEL, base: { service: 'worker' } });
const db = createDb(config.DATABASE_URL);
const boss = createBoss(config.DATABASE_URL, 'worker');
boss.on('error', (err) => logger.error({ err }, 'pg-boss error'));
await boss.start();

await registerWorkers(boss, createServices({ db, boss, config, logger }), logger);
logger.info('worker started');

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down; finishing active jobs');
    // Graceful: stop fetching, wait for active jobs. Anything interrupted is retried after its
    // expiry by another worker, which is why every handler is idempotent.
    await boss.stop({ graceful: true, close: true, timeout: 30_000 });
    await db.destroy();
    process.exit(0);
  });
}
