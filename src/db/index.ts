import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite, type PgliteDatabase } from 'drizzle-orm/pglite';
import { PGlite } from '@electric-sql/pglite';
import * as schema from './schema.ts';

export type AppDatabase = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;

let dbInstance: AppDatabase | null = null;
let pgPool: Pool | null = null;
let pgliteClient: PGlite | null = null;
let dbMode: 'neon-pg' | 'pglite-disk' = 'pglite-disk';

export function getDbMode() {
  return dbMode;
}

export async function initDatabase(): Promise<AppDatabase> {
  if (dbInstance) return dbInstance;

  const databaseUrl = process.env.DATABASE_URL?.trim();

  if (databaseUrl) {
    const useSsl =
      databaseUrl.includes('neon.tech') ||
      databaseUrl.includes('sslmode=require') ||
      process.env.PG_SSL === 'true';

    pgPool = new Pool({
      connectionString: databaseUrl,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
      max: 15,
      idleTimeoutMillis: 30000,
    });
    dbMode = 'neon-pg';
    dbInstance = drizzlePg(pgPool, { schema });
  } else {
    const dataDir = path.resolve(process.cwd(), '.data', 'pgdata');
    fs.mkdirSync(dataDir, { recursive: true });
    pgliteClient = new PGlite(dataDir);
    await pgliteClient.waitReady;
    dbMode = 'pglite-disk';
    dbInstance = drizzlePglite(pgliteClient, { schema });
  }

  await runMigrations();
  return dbInstance;
}

export function getDb(): AppDatabase {
  if (!dbInstance) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return dbInstance;
}

export async function executeRawSql(sqlText: string): Promise<void> {
  if (pgPool) {
    await pgPool.query(sqlText);
  } else if (pgliteClient) {
    await pgliteClient.exec(sqlText);
  } else {
    throw new Error('No database driver initialized.');
  }
}

export async function checkDbHealth(): Promise<{ ok: boolean; driver: string }> {
  try {
    if (pgPool) {
      await pgPool.query('SELECT 1');
      return { ok: true, driver: 'postgresql' };
    }
    if (pgliteClient) {
      await pgliteClient.query('SELECT 1');
      return { ok: true, driver: 'pglite-postgres' };
    }
    return { ok: false, driver: 'uninitialized' };
  } catch {
    return { ok: false, driver: dbMode };
  }
}

async function runMigrations(): Promise<void> {
  const migrationsDir = path.resolve(process.cwd(), 'src', 'db', 'migrations');
  if (!fs.existsSync(migrationsDir)) return;

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const sqlContent = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await executeRawSql(sqlContent);
    if (pgPool) {
      await pgPool.query(
        'INSERT INTO _schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
        [file]
      );
    } else if (pgliteClient) {
      await pgliteClient.query(
        'INSERT INTO _schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
        [file]
      );
    }
  }
}

export async function closeDatabase(): Promise<void> {
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
  }
  if (pgliteClient) {
    await pgliteClient.close();
    pgliteClient = null;
  }
  dbInstance = null;
}
