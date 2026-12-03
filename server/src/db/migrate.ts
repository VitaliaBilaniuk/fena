import { pathToFileURL } from 'node:url';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import { loadConfig } from '../config.js';
import { createBoss, ensureQueues } from '../queue/boss.js';
import { createDb, type Db } from './database.js';
import * as m001 from './migrations/001_initial_schema.js';

/** Static list (instead of scanning a folder) so migrations work the same from src and dist. */
const provider: MigrationProvider = {
  async getMigrations(): Promise<Record<string, Migration>> {
    return { '001_initial_schema': m001 };
  },
};

/**
 * Applies app schema migrations, installs/upgrades the pg-boss schema and declares queues.
 * Run once per deploy (e.g. a release job), not on every instance start.
 */
export async function migrate(db: Db, databaseUrl: string): Promise<void> {
  const migrator = new Migrator({ db, provider });
  const { error, results } = await migrator.migrateToLatest();
  for (const r of results ?? []) console.log(`migration ${r.migrationName}: ${r.status}`);
  if (error) throw error;

  const boss = createBoss(databaseUrl, 'migrator');
  await boss.start();
  try {
    await ensureQueues(boss);
  } finally {
    await boss.stop({ graceful: false, close: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const config = loadConfig();
  const db = createDb(config.DATABASE_URL);
  try {
    await migrate(db, config.DATABASE_URL);
    console.log('database is up to date');
  } finally {
    await db.destroy();
  }
}
