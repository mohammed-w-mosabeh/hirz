import { is } from 'drizzle-orm';
import { getTableConfig as pgConfig, PgTable } from 'drizzle-orm/pg-core';
import { getTableConfig as sqliteConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as pg from './pg.ts';
import * as sqlite from './sqlite.ts';

/**
 * Dual-dialect schema (ADR 0001): `pg.ts` and `sqlite.ts` must stay in lockstep. Same tables, same
 * columns with the same nullability and primary keys, same indexes (name, columns, uniqueness), and the
 * same foreign keys with the same delete behaviour, so a Postgres deployment never behaves differently
 * from the default SQLite one.
 */

type Shape = {
  name: string;
  columns: Record<string, { notNull: boolean; primary: boolean }>;
  primaryKeys: string[][];
  indexes: Record<string, { columns: string[]; unique: boolean }>;
  foreignKeys: string[];
};

function shapeOf(cfg: ReturnType<typeof pgConfig> | ReturnType<typeof sqliteConfig>): Shape {
  const colName = (c: unknown) => (c as { name?: string }).name ?? String(c);
  return {
    name: cfg.name,
    columns: Object.fromEntries(cfg.columns.map((c) => [c.name, { notNull: c.notNull, primary: c.primary }])),
    primaryKeys: cfg.primaryKeys.map((pk) => pk.columns.map((c) => c.name).sort()),
    indexes: Object.fromEntries(
      cfg.indexes.map((i) => [
        i.config.name,
        { columns: i.config.columns.map(colName), unique: !!i.config.unique },
      ]),
    ),
    foreignKeys: cfg.foreignKeys
      .map((fk) => {
        const r = fk.reference();
        return `${r.columns.map((c) => c.name).join(',')}->${getName(r.foreignTable)}(${r.foreignColumns.map((c) => c.name).join(',')}) on delete ${fk.onDelete ?? 'no action'}`;
      })
      .sort(),
  };
}
const getName = (t: unknown) => (is(t, PgTable) ? pgConfig(t).name : sqliteConfig(t as SQLiteTable).name);

const pgTables = Object.entries(pg).filter(([, v]) => is(v, PgTable)) as [string, PgTable][];
const sqliteTables = Object.entries(sqlite).filter(([, v]) => is(v, SQLiteTable)) as [string, SQLiteTable][];

describe('pg and sqlite schemas are in lockstep', () => {
  it('export the same tables under the same names', () => {
    expect(pgTables.map(([k]) => k).sort()).toEqual(sqliteTables.map(([k]) => k).sort());
    expect(pgTables.length).toBeGreaterThan(40);
  });

  it.each(pgTables.map(([k]) => k))('%s has the same columns, keys, indexes and foreign keys', (key) => {
    const p = shapeOf(pgConfig(pg[key as keyof typeof pg] as PgTable));
    const s = shapeOf(sqliteConfig(sqlite[key as keyof typeof sqlite] as SQLiteTable));
    expect(p).toEqual(s);
  });
});
