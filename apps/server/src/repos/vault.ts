import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import { newId, type HirzDb, type sqliteSchema } from '@hirz/db';
import type { DerivedEntry, ImportCreate, ImportDiff, ImportSummary, VaultOverview } from '@hirz/shared';

export type VaultImportRow = typeof sqliteSchema.vaultImports.$inferSelect;
export type VaultEntryRow = typeof sqliteSchema.vaultEntries.$inferSelect;
export type CsWrapRow = typeof sqliteSchema.clientSecretWraps.$inferSelect;

/** Weak = zxcvbn score ≤ 2. */
export const isWeak = (e: Pick<DerivedEntry, 'strength'>) => e.strength !== null && e.strength <= 2;

export function summarize(entries: DerivedEntry[], skipped: number): ImportSummary['summary'] {
  const groups = new Map<string, number>();
  for (const e of entries) if (e.reuseGroup) groups.set(e.reuseGroup, (groups.get(e.reuseGroup) ?? 0) + 1);
  const reused = [...groups.values()].filter((n) => n > 1);
  return {
    skipped,
    weak: entries.filter(isWeak).length,
    pwned: entries.filter((e) => (e.pwnedCount ?? 0) > 0).length,
    pwnedChecked: entries.some((e) => e.pwnedCount !== null),
    reusedGroups: reused.length,
    reusedEntries: reused.reduce((a, b) => a + b, 0),
    insecure: entries.filter((e) => e.urlInsecure).length,
    withTotp: entries.filter((e) => e.hasTotp).length,
  };
}

/**
 * Merged view (ADR 0012): the latest import of each source; within that, one entry per
 * (domain, username index), keeping the most recently changed password.
 */
export function mergeLatest(imports: VaultImportRow[], entries: VaultEntryRow[]): VaultEntryRow[] {
  const latestBySource = new Map<string, VaultImportRow>();
  for (const i of imports) {
    const cur = latestBySource.get(i.sourceType);
    if (!cur || i.importedAt > cur.importedAt) latestBySource.set(i.sourceType, i);
  }
  const keep = new Map([...latestBySource.values()].map((i) => [i.id, i.importedAt]));
  const out = new Map<string, VaultEntryRow & { _at: number }>();
  for (const e of entries) {
    const importedAt = keep.get(e.importId);
    if (importedAt === undefined) continue;
    // Entries without a domain or username can't be matched across managers: keep each.
    const key = e.domain && e.usernameBidx ? `${e.domain}|${e.usernameBidx}` : `solo|${e.id}`;
    const at = e.pwModifiedAt ?? importedAt;
    const cur = out.get(key);
    if (!cur || at > cur._at) out.set(key, { ...e, _at: at });
  }
  return [...out.values()].map(({ _at: _, ...e }) => e);
}

type DiffEntry = Pick<
  VaultEntryRow,
  'domain' | 'usernameBidx' | 'strength' | 'pwnedCount' | 'reuseGroup' | 'urlInsecure'
>;
type Flag = keyof ImportDiff['fixed'];

/**
 * Re-import diff (ADR 0021): compare two merged views by (domain, username index). Entries without both
 * can't be matched and are left out. A flag is compared only when both sides know it (a skipped breach
 * check is not a fix). Derived facts only, so nothing new is learnt.
 */
export function diffMerged(before: DiffEntry[], after: DiffEntry[], previous: string | null): ImportDiff {
  const index = (list: DiffEntry[]) => {
    const counts = new Map<string, number>();
    for (const e of list) if (e.reuseGroup) counts.set(e.reuseGroup, (counts.get(e.reuseGroup) ?? 0) + 1);
    const flags = (e: DiffEntry): Record<Flag, boolean | null> => ({
      breached: e.pwnedCount === null ? null : e.pwnedCount > 0,
      weak: e.strength === null ? null : isWeak(e),
      reused: e.reuseGroup === null ? null : (counts.get(e.reuseGroup) ?? 0) > 1,
      insecure: e.urlInsecure,
    });
    const out = new Map<string, { e: DiffEntry; f: Record<Flag, boolean | null> }>();
    for (const e of list)
      if (e.domain && e.usernameBidx) out.set(`${e.domain}|${e.usernameBidx}`, { e, f: flags(e) });
    return out;
  };
  const b = index(before);
  const a = index(after);
  const zero = (): Record<Flag, number> => ({ breached: 0, weak: 0, reused: 0, insecure: 0 });
  const diff: ImportDiff = { previous, added: 0, removed: 0, changed: 0, fixed: zero(), regressed: zero() };
  for (const k of b.keys()) if (!a.has(k)) diff.removed++;
  for (const [k, now] of a) {
    const was = b.get(k);
    if (!was) {
      diff.added++;
      continue;
    }
    if (was.e.reuseGroup && now.e.reuseGroup && was.e.reuseGroup !== now.e.reuseGroup) diff.changed++;
    for (const f of Object.keys(now.f) as Flag[]) {
      const x = was.f[f];
      const y = now.f[f];
      if (x === null || y === null || x === y) continue;
      if (x) diff.fixed[f]++;
      else diff.regressed[f]++;
    }
  }
  return diff;
}

export class VaultRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t;
  }

  async createImport(userId: string, body: ImportCreate, now = Date.now()): Promise<VaultImportRow> {
    const previous = (await this.imports(userId))[0]?.id ?? null;
    const before = (await this.mergedEntries(userId)).merged;
    const row: VaultImportRow = {
      id: newId('imp'),
      userId,
      sourceType: body.sourceType,
      via: body.via,
      importedAt: now,
      entryCount: body.entries.length,
      summaryJson: summarize(body.entries, body.skipped),
    };
    await this.h.db.insert(this.t.vaultImports).values(row);
    // Chunked inserts keep statements under SQLite's variable limit.
    for (let i = 0; i < body.entries.length; i += 500) {
      await this.h.db.insert(this.t.vaultEntries).values(
        body.entries.slice(i, i + 500).map((e) => ({
          id: newId('ven'),
          importId: row.id,
          userId,
          accountId: null,
          ...e,
          householdReuseTag: e.householdReuseTag ?? null,
        })),
      );
    }
    const after = (await this.mergedEntries(userId)).merged;
    row.summaryJson = { ...row.summaryJson, diff: diffMerged(before, after, previous) };
    await this.h.db
      .update(this.t.vaultImports)
      .set({ summaryJson: row.summaryJson })
      .where(eq(this.t.vaultImports.id, row.id));
    return row;
  }

  async imports(userId: string): Promise<VaultImportRow[]> {
    const t = this.t.vaultImports;
    return this.h.db.select().from(t).where(eq(t.userId, userId)).orderBy(desc(t.importedAt));
  }

  async importOwnedBy(userId: string, id: string): Promise<VaultImportRow | undefined> {
    const t = this.t.vaultImports;
    const [row] = await this.h.db
      .select()
      .from(t)
      .where(and(eq(t.id, id), eq(t.userId, userId)))
      .limit(1);
    return row;
  }

  async deleteImport(id: string): Promise<void> {
    await this.h.db.delete(this.t.vaultImports).where(eq(this.t.vaultImports.id, id));
  }

  /** Drop a member's household reuse tags (left the household, lost or rotated HRK — ADR 0019). */
  async clearHouseholdTags(userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    const t = this.t.vaultEntries;
    await this.h.db.update(t).set({ householdReuseTag: null }).where(inArray(t.userId, userIds));
  }

  async deleteAllImports(userId: string): Promise<void> {
    await this.h.db.delete(this.t.vaultImports).where(eq(this.t.vaultImports.userId, userId));
  }

  async mergedEntries(userId: string): Promise<{ merged: VaultEntryRow[]; total: number }> {
    const imports = await this.imports(userId);
    if (imports.length === 0) return { merged: [], total: 0 };
    const t = this.t.vaultEntries;
    const bySource = new Map<string, VaultImportRow>();
    // `imports` is newest first, so the first one seen per source is the latest.
    for (const i of imports) if (!bySource.has(i.sourceType)) bySource.set(i.sourceType, i);
    const ids = [...bySource.values()].map((i) => i.id);
    const entries = await this.h.db.select().from(t).where(inArray(t.importId, ids)).orderBy(asc(t.id));
    return { merged: mergeLatest(imports, entries), total: entries.length };
  }

  async overview(userId: string): Promise<VaultOverview> {
    const { merged, total } = await this.mergedEntries(userId);
    const groups = new Map<string, Set<string | null>>();
    const counts = new Map<string, number>();
    for (const e of merged) {
      if (!e.reuseGroup) continue;
      counts.set(e.reuseGroup, (counts.get(e.reuseGroup) ?? 0) + 1);
      (groups.get(e.reuseGroup) ?? groups.set(e.reuseGroup, new Set()).get(e.reuseGroup)!).add(e.domain);
    }
    return {
      entries: merged.length,
      weak: merged.filter(isWeak).length,
      pwned: merged.filter((e) => (e.pwnedCount ?? 0) > 0).length,
      pwnedChecked: merged.some((e) => e.pwnedCount !== null),
      reusedGroups: [...counts]
        .filter(([, n]) => n > 1)
        .map(([g]) => ({ reuseGroup: g, domains: [...groups.get(g)!].sort() })),
      insecure: merged.filter((e) => e.urlInsecure).length,
      duplicatesMerged: total - merged.length,
    };
  }

  // ---- Client Secret wraps ----

  async wraps(userId: string): Promise<CsWrapRow[]> {
    const t = this.t.clientSecretWraps;
    return this.h.db.select().from(t).where(eq(t.userId, userId)).orderBy(asc(t.createdAt));
  }

  async addWrap(row: CsWrapRow): Promise<void> {
    const t = this.t.clientSecretWraps;
    // Re-wrapping for the same passkey (or the passphrase) replaces the old wrap.
    await this.h.db
      .delete(t)
      .where(
        row.kind === 'passphrase'
          ? and(eq(t.userId, row.userId), eq(t.kind, 'passphrase'))
          : and(eq(t.userId, row.userId), eq(t.credentialId, row.credentialId!)),
      );
    await this.h.db.insert(t).values(row);
  }

  async deleteWrap(userId: string, id: string): Promise<boolean> {
    const t = this.t.clientSecretWraps;
    const rows = await this.h.db
      .delete(t)
      .where(and(eq(t.id, id), eq(t.userId, userId)))
      .returning({ id: t.id });
    return rows.length > 0;
  }

  async otherWrapCount(userId: string, exceptId: string): Promise<number> {
    const t = this.t.clientSecretWraps;
    const rows = await this.h.db
      .select({ id: t.id })
      .from(t)
      // Device wraps (ADR 0020) don't unlock the web app, so they never count as the remaining method.
      .where(and(eq(t.userId, userId), ne(t.id, exceptId), ne(t.kind, 'device')));
    return rows.length;
  }

  /** A revoked CLI device takes its CS wrap with it (ADR 0020). */
  async deleteDeviceWrap(userId: string, deviceId: string): Promise<void> {
    const t = this.t.clientSecretWraps;
    await this.h.db
      .delete(t)
      .where(and(eq(t.userId, userId), eq(t.kind, 'device'), eq(t.credentialId, deviceId)));
  }

  async deleteAllWraps(userId: string): Promise<void> {
    await this.h.db.delete(this.t.clientSecretWraps).where(eq(this.t.clientSecretWraps.userId, userId));
  }
}
