import pg from 'pg';
import { createDb } from '../src/db/database.js';
import { migrate } from '../src/db/migrate.js';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://fena:fena@localhost:5432/fena_test';

/** Creates (if needed) and migrates the dedicated test database once per run. */
export default async function setup(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).toString() });
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE "${dbName}"`);
  } catch (error) {
    throw new Error(`Cannot reach Postgres for tests. Is it running? (npm run db:up)\n${String(error)}`);
  } finally {
    await admin.end();
  }

  const db = createDb(TEST_DATABASE_URL);
  try {
    await migrate(db, TEST_DATABASE_URL);
  } finally {
    await db.destroy();
  }
}
