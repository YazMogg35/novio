import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

/** Arbitrary constant so concurrent containers never run migrations at the same time. */
const MIGRATION_LOCK_ID = 727_001;

export const defaultMigrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

export async function runMigrations(url: string, migrationsFolder = defaultMigrationsFolder) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {});
    await client.end();
  }
}
