import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate as migrateSqlite } from 'drizzle-orm/better-sqlite3/migrator';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import type { HirzDb } from './client.ts';

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

export interface MigrateResult {
  applied: number;
  backupPath?: string;
}

function journalCount(dialect: 'sqlite' | 'pg'): number {
  const j = JSON.parse(readFileSync(join(MIGRATIONS, dialect, 'meta', '_journal.json'), 'utf8')) as {
    entries: unknown[];
  };
  return j.entries.length;
}

/**
 * Forward-only migration at boot. On SQLite, a consistent backup copy of an existing, non-empty
 * database is taken before any pending migration is applied (PLAN §14).
 */
export async function migrateDatabase(h: HirzDb, opts: { backupDir?: string } = {}): Promise<MigrateResult> {
  const total = journalCount(h.dialect);
  if (h.dialect === 'sqlite' && h.sqlite) {
    const { client, db, path } = h.sqlite;
    const hasTable = client
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'")
      .get();
    const done = hasTable
      ? (client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n
      : 0;
    const pending = total - done;
    let backupPath: string | undefined;
    if (pending > 0 && done > 0 && path !== ':memory:' && existsSync(path) && statSync(path).size > 0) {
      const dir = opts.backupDir ?? join(path, '..', 'backups');
      mkdirSync(dir, { recursive: true });
      backupPath = join(dir, `pre-migrate-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
      await client.backup(backupPath);
    }
    migrateSqlite(db, { migrationsFolder: join(MIGRATIONS, 'sqlite') });
    return { applied: Math.max(0, pending), ...(backupPath ? { backupPath } : {}) };
  }
  if (h.pg) {
    // PG: operators are expected to use pg_dump-based backups; Hirz logs a warning upstream.
    await migratePg(h.pg.db, { migrationsFolder: join(MIGRATIONS, 'pg') });
    return { applied: -1 };
  }
  throw new Error('database handle has no driver');
}
