import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTableColumns, getTableName, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AuditLog, canonicalJson, GENESIS_HASH } from './audit.ts';
import { openDatabase, type HirzDb } from './client.ts';
import { newId, randomToken } from './ids.ts';
import { migrateDatabase } from './migrate.ts';
import * as pgSchema from './schema/pg.ts';
import * as sqliteSchema from './schema/sqlite.ts';

const open: HirzDb[] = [];

const SQLITE_MIGRATIONS = new URL('../migrations/sqlite/', import.meta.url);
const journal = JSON.parse(readFileSync(new URL('meta/_journal.json', SQLITE_MIGRATIONS), 'utf8')) as {
  entries: { tag: string }[];
};
const lastMigrationSql = () =>
  readFileSync(new URL(`${journal.entries.at(-1)!.tag}.sql`, SQLITE_MIGRATIONS), 'utf8');
/** SQL that undoes the last migration's effects: created indexes, added columns, then created tables. */
const undoLastMigration = () => {
  const sql = lastMigrationSql();
  const indexes = [...sql.matchAll(/CREATE (?:UNIQUE )?INDEX `(\w+)`/g)].map((m) => `DROP INDEX ${m[1]}; `);
  const columns = [...sql.matchAll(/ALTER TABLE `(\w+)` ADD `(\w+)`/g)].map(
    (m) => `ALTER TABLE ${m[1]} DROP COLUMN ${m[2]}; `,
  );
  const tables = [...sql.matchAll(/CREATE TABLE `(\w+)`/g)].map((m) => `DROP TABLE ${m[1]}; `).reverse();
  return [...indexes, ...columns, ...tables].join('');
};
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});

function sqliteDb(path = ':memory:'): HirzDb {
  const h = openDatabase({ dialect: 'sqlite', path });
  open.push(h);
  return h;
}

function shape(schema: Record<string, unknown>) {
  const out: Record<string, string[]> = {};
  for (const v of Object.values(schema)) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const name = getTableName(v as any);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      out[name] = Object.values(getTableColumns(v as any))
        .map((c) => (c as { name: string }).name)
        .sort();
    } catch {
      /* not a table */
    }
  }
  return out;
}

describe('schema parity (ADR 0001)', () => {
  it('sqlite and pg schemas expose identical tables and columns', () => {
    const a = shape(sqliteSchema);
    expect(Object.keys(a).length).toBeGreaterThanOrEqual(8);
    expect(a).toEqual(shape(pgSchema));
  });
});

describe('ids', () => {
  it('generates prefixed random ids and tokens', () => {
    expect(newId('usr')).toMatch(/^usr_[A-Za-z0-9_-]{22}$/);
    expect(newId('usr')).not.toBe(newId('usr'));
    expect(randomToken()).toHaveLength(43);
  });
});

describe('sqlite migrations', () => {
  it('migrates a fresh database and is idempotent', async () => {
    const h = sqliteDb();
    expect((await migrateDatabase(h)).applied).toBe(journal.entries.length);
    expect((await migrateDatabase(h)).applied).toBe(0);
    const tables = h
      .sqlite!.client.prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(tables).toEqual(
      expect.arrayContaining(['users', 'sessions', 'audit_log', 'app_meta', 'provider_settings', 'jobs']),
    );
    expect(h.sqlite!.client.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('takes a backup before applying pending migrations to an existing db', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hirz-db-'));
    const h = sqliteDb(join(dir, 'hirz.sqlite'));
    await migrateDatabase(h);
    expect(h.sqlite!.client.pragma('journal_mode', { simple: true })).toBe('wal');
    // Simulate an older install: roll back the last migration's bookkeeping and effects.
    h.sqlite!.client.exec(
      undoLastMigration() +
        'DELETE FROM __drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations);',
    );
    const r = await migrateDatabase(h, { backupDir: join(dir, 'backups') });
    expect(r.applied).toBe(1);
    expect(r.backupPath).toBeDefined();
    expect(readdirSync(join(dir, 'backups'))).toHaveLength(1);
  });
});

async function auditSuite(h: HirzDb) {
  const log = new AuditLog(h);
  const a = await log.append({ action: 'setup.complete', actor: 'usr_1', meta: { locale: 'ar', b: 1 } });
  expect(a.prevHash).toBe(GENESIS_HASH);
  const b = await log.append({ action: 'auth.login', actor: 'usr_1', ipHash: 'ip' });
  expect(b.prevHash).toBe(a.hash);
  await Promise.all(Array.from({ length: 10 }, (_, i) => log.append({ action: `bulk.${i}` })));
  expect(await log.verifyChain()).toEqual({ valid: true, checked: 12, brokenAt: null });
  const listed = await log.list({ limit: 5 });
  expect(listed).toHaveLength(5);
  expect(listed[0]!.id).toBeGreaterThan(listed[1]!.id);
  expect(await log.list({ beforeId: b.id })).toHaveLength(1);
  return { log, a, b };
}

describe('audit log (sqlite)', () => {
  it('chains entries and verifies', async () => {
    const h = sqliteDb();
    await migrateDatabase(h);
    await auditSuite(h);
  });

  it('rejects UPDATE and DELETE at the database level', async () => {
    const h = sqliteDb();
    await migrateDatabase(h);
    await new AuditLog(h).append({ action: 'x' });
    expect(() => h.sqlite!.client.exec("UPDATE audit_log SET action='y'")).toThrow(/append-only/);
    expect(() => h.sqlite!.client.exec('DELETE FROM audit_log')).toThrow(/append-only/);
  });

  it('detects tampering when triggers are bypassed (stolen DB file scenario)', async () => {
    const h = sqliteDb();
    await migrateDatabase(h);
    const { log, b } = await auditSuite(h);
    h.sqlite!.client.exec('DROP TRIGGER audit_log_no_update');
    h.sqlite!.client.prepare("UPDATE audit_log SET actor='attacker' WHERE id = ?").run(b.id);
    expect(await log.verifyChain()).toMatchObject({ valid: false, brokenAt: b.id });
  });

  it('canonical JSON sorts keys recursively', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}',
    );
  });
});

const PG_URL = process.env.HIRZ_TEST_PG_URL;
describe.skipIf(!PG_URL)('postgres (HIRZ_TEST_PG_URL)', () => {
  it('migrates, chains audit entries, and enforces append-only', async () => {
    const h = openDatabase({ dialect: 'pg', url: PG_URL! });
    open.push(h);
    await h.pg!.db.execute(
      sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS drizzle CASCADE;`,
    );
    await migrateDatabase(h);
    await migrateDatabase(h);
    await auditSuite(h);
    await expect(h.pg!.db.execute(sql`UPDATE audit_log SET action = 'y'`)).rejects.toThrow();
    await expect(h.pg!.db.execute(sql`DELETE FROM audit_log`)).rejects.toThrow();
    // Generic builder code works on the substituted PG instance.
    await h.db.insert(h.t.appMeta).values({ key: 'k', value: 'v', updatedAt: Date.now() });
    const [row] = await h.db.select().from(h.t.appMeta);
    expect(row).toMatchObject({ key: 'k', value: 'v' });
    expect(typeof row!.updatedAt).toBe('number');
  });
});
