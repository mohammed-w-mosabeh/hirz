import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle as drizzleSqlite, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as pgSchema from './schema/pg.ts';
import * as sqliteSchema from './schema/sqlite.ts';

export type Tables = typeof sqliteSchema;
/**
 * Dialect-neutral handle. `db`/`t` are typed with the SQLite schema; on Postgres the PG instance is
 * substituted at runtime (same table/column names and JS value types — ADR 0001). Generic code must
 * stick to the builder API shared by both (`await db.select()...`, `.returning()`), never `.get()`/
 * `.all()`/`.run()` or sync transactions.
 */
export interface HirzDb {
  dialect: 'sqlite' | 'pg';
  db: BetterSQLite3Database<Tables>;
  t: Tables;
  sqlite?: { client: Database.Database; db: BetterSQLite3Database<Tables>; path: string };
  pg?: { pool: pg.Pool; db: NodePgDatabase<typeof pgSchema> };
  /** Cheap liveness query. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export type DbTarget = { dialect: 'sqlite'; path: string } | { dialect: 'pg'; url: string };

export function openDatabase(target: DbTarget): HirzDb {
  if (target.dialect === 'sqlite') {
    if (target.path !== ':memory:') mkdirSync(dirname(target.path), { recursive: true });
    const client = new Database(target.path);
    client.pragma('journal_mode = WAL');
    client.pragma('foreign_keys = ON');
    client.pragma('busy_timeout = 5000');
    client.pragma('synchronous = NORMAL');
    const db = drizzleSqlite(client, { schema: sqliteSchema });
    return {
      dialect: 'sqlite',
      db,
      t: sqliteSchema,
      sqlite: { client, db, path: target.path },
      ping: async () => void client.prepare('SELECT 1').get(),
      close: async () => void client.close(),
    };
  }
  const pool = new pg.Pool({ connectionString: target.url, max: 10 });
  const db = drizzlePg(pool, { schema: pgSchema });
  return {
    dialect: 'pg',
    db: db as unknown as BetterSQLite3Database<Tables>,
    t: pgSchema as unknown as Tables,
    pg: { pool, db },
    ping: async () => void (await pool.query('SELECT 1')),
    close: () => pool.end(),
  };
}
