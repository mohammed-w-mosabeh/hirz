import { createHash } from 'node:crypto';
import { asc, desc, sql } from 'drizzle-orm';
import type { HirzDb } from './client.ts';
import * as pgSchema from './schema/pg.ts';

export const GENESIS_HASH = '0'.repeat(64);

export interface AuditInput {
  action: string;
  actor?: string | null;
  target?: string | null;
  ipHash?: string | null;
  meta?: Record<string, unknown> | null;
  at?: number;
}

export interface AuditRow {
  id: number;
  at: number;
  actor: string | null;
  action: string;
  target: string | null;
  ipHash: string | null;
  meta: Record<string, unknown> | null;
  prevHash: string;
  hash: string;
}

/** Deterministic JSON: object keys sorted recursively. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}

export function auditHash(
  prevHash: string,
  e: Pick<AuditRow, 'at' | 'actor' | 'action' | 'target' | 'ipHash' | 'meta'>,
): string {
  const body = canonicalJson({
    at: e.at,
    actor: e.actor,
    action: e.action,
    target: e.target,
    ipHash: e.ipHash,
    meta: e.meta,
  });
  return createHash('sha256').update(`${prevHash}\n${body}`).digest('hex');
}

/**
 * Append-only, hash-chained audit log (PLAN §5.3). The table also has DB triggers that reject
 * UPDATE/DELETE. Appends are serialized per dialect so the chain never forks.
 */
export class AuditLog {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }

  async append(input: AuditInput): Promise<AuditRow> {
    const base = {
      at: input.at ?? Date.now(),
      actor: input.actor ?? null,
      action: input.action,
      target: input.target ?? null,
      ipHash: input.ipHash ?? null,
      meta: input.meta ?? null,
    };
    const t = this.h.t.auditLog;
    if (this.h.dialect === 'sqlite' && this.h.sqlite) {
      const db = this.h.sqlite.db;
      return db.transaction(
        (tx) => {
          const last = tx.select({ hash: t.hash }).from(t).orderBy(desc(t.id)).limit(1).get();
          const prevHash = last?.hash ?? GENESIS_HASH;
          const hash = auditHash(prevHash, base);
          return tx
            .insert(t)
            .values({ ...base, prevHash, hash })
            .returning()
            .get() as AuditRow;
        },
        { behavior: 'immediate' },
      );
    }
    if (!this.h.pg) throw new Error('database handle has no driver');
    return this.h.pg.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(727274)`); // 'hirz' audit lock
      const pt = pgSchema.auditLog;
      const [last] = await tx.select({ hash: pt.hash }).from(pt).orderBy(desc(pt.id)).limit(1);
      const prevHash = last?.hash ?? GENESIS_HASH;
      const hash = auditHash(prevHash, base);
      const [row] = await tx
        .insert(pt)
        .values({ ...base, prevHash, hash })
        .returning();
      return row as AuditRow;
    });
  }

  async list(opts: { limit?: number; beforeId?: number } = {}): Promise<AuditRow[]> {
    const t = this.h.t.auditLog;
    const q = this.h.db
      .select()
      .from(t)
      .where(opts.beforeId ? sql`${t.id} < ${opts.beforeId}` : undefined)
      .orderBy(desc(t.id))
      .limit(Math.min(opts.limit ?? 100, 500));
    return (await q) as AuditRow[];
  }

  /** Recompute the whole chain. Returns the id of the first broken entry, if any. */
  async verifyChain(): Promise<{ valid: boolean; checked: number; brokenAt: number | null }> {
    const t = this.h.t.auditLog;
    const rows = (await this.h.db.select().from(t).orderBy(asc(t.id))) as AuditRow[];
    let prev = GENESIS_HASH;
    for (const r of rows) {
      if (r.prevHash !== prev || auditHash(prev, r) !== r.hash) {
        return { valid: false, checked: rows.length, brokenAt: r.id };
      }
      prev = r.hash;
    }
    return { valid: true, checked: rows.length, brokenAt: null };
  }
}
