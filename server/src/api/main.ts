import { pino } from 'pino';
import { loadConfig } from '../config.js';
import { createServices } from '../container.js';
import { createDb } from '../db/database.js';
import { createBoss } from '../queue/boss.js';
import { buildApp } from './app.js';

/**
 * API process: stateless HTTP. Scales horizontally behind a load balancer; all shared
 * state lives in Postgres. It only *enqueues* background work, never runs it.
 */
const config = loadConfig();
const logger = pino({ level: config.LOG_LEVEL, base: { service: 'api' } });
const db = createDb(config.DATABASE_URL);
const boss = createBoss(config.DATABASE_URL, 'producer');
boss.on('error', (err) => logger.error({ err }, 'pg-boss error'));
await boss.start();

const app = await buildApp({ db, services: createServices({ db, boss, config, logger }), config });
await app.listen({ port: config.API_PORT, host: '0.0.0.0' });

// Graceful shutdown: stop accepting requests, let in-flight ones finish, then close pools.
let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    await app.close();
    await boss.stop({ graceful: true, close: true });
    await db.destroy();
    process.exit(0);
  });
}
