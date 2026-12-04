import { and, asc, eq, inArray } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';
import type { AccountDomain } from '../breaches/match.ts';

export type AccountRow = typeof sqliteSchema.accounts.$inferSelect;
export type DatasetRow = typeof sqliteSchema.siteDatasets.$inferSelect;
export type DatasetId = DatasetRow['dataset'];

export const accountNotesAad = (id: string) => ({ table: 'accounts', column: 'notes_enc', rowId: id });

/** Accounts (ADR 0013). User-facing reads always pass the owning user id. */
export class AccountsRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t.accounts;
  }

  async forUser(userId: string): Promise<AccountRow[]> {
    const t = this.t;
    return this.h.db.select().from(t).where(eq(t.userId, userId)).orderBy(asc(t.domain), asc(t.createdAt));
  }

  async ownedBy(userId: string, id: string): Promise<AccountRow | undefined> {
    const t = this.t;
    const [row] = await this.h.db
      .select()
      .from(t)
      .where(and(eq(t.id, id), eq(t.userId, userId)))
      .limit(1);
    return row;
  }

  async insert(rows: AccountRow[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 200) await this.h.db.insert(this.t).values(rows.slice(i, i + 200));
  }

  async update(id: string, patch: Partial<Omit<AccountRow, 'id' | 'userId'>>): Promise<void> {
    await this.h.db.update(this.t).set(patch).where(eq(this.t.id, id));
  }

  /** Shared accounts of a household (ADR 0019); callers check membership. */
  async sharedIn(householdId: string): Promise<AccountRow[]> {
    const t = this.t;
    return this.h.db.select().from(t).where(eq(t.householdId, householdId)).orderBy(asc(t.domain));
  }

  /** A member left: their shared accounts become personal again. */
  async unshareFor(userId: string): Promise<void> {
    const t = this.t;
    await this.h.db.update(t).set({ householdId: null }).where(eq(t.userId, userId));
  }

  /** Move a shared account to another owner (household admin, ADR 0019). */
  async reassign(
    id: string,
    userId: string,
    patch: Partial<Omit<AccountRow, 'id' | 'userId'>>,
  ): Promise<void> {
    await this.h.db
      .update(this.t)
      .set({ ...patch, userId })
      .where(eq(this.t.id, id));
    // The old owner's keys don't apply to the new owner (ADR 0022).
    await this.h.db.delete(this.h.t.keyEnrollments).where(eq(this.h.t.keyEnrollments.accountId, id));
    // Drills belong to the owner who answered them.
    await this.h.db.delete(this.h.t.recoveryDrills).where(eq(this.h.t.recoveryDrills.accountId, id));
  }

  async delete(ids: string[]): Promise<void> {
    for (let i = 0; i < ids.length; i += 500)
      await this.h.db.delete(this.t).where(inArray(this.t.id, ids.slice(i, i + 500)));
  }

  /** Active accounts of every user, for service-breached matching (ADR 0011). */
  async allDomains(): Promise<AccountDomain[]> {
    const t = this.t;
    const rows = await this.h.db
      .select({ userId: t.userId, accountId: t.id, domain: t.domain })
      .from(t)
      .where(eq(t.status, 'active'));
    return rows;
  }

  /** Point vault entries at their account (ADR 0012's `account_id`). */
  async linkEntries(accountId: string, entryIds: string[]): Promise<void> {
    const v = this.h.t.vaultEntries;
    for (let i = 0; i < entryIds.length; i += 500)
      await this.h.db
        .update(v)
        .set({ accountId })
        .where(inArray(v.id, entryIds.slice(i, i + 500)));
  }

  // ---- Site datasets ----

  /** Replace a dataset wholesale. */
  async replaceDataset(dataset: DatasetId, data: Map<string, object>, now = Date.now()): Promise<void> {
    const t = this.h.t.siteDatasets;
    await this.h.db.delete(t).where(eq(t.dataset, dataset));
    const rows = [...data].map(([domain, d]) => ({
      id: `${dataset}:${domain}`,
      dataset,
      domain,
      data: d as Record<string, unknown>,
      syncedAt: now,
    }));
    for (let i = 0; i < rows.length; i += 500) await this.h.db.insert(t).values(rows.slice(i, i + 500));
  }

  /** Every row of one dataset (the browser extension matches locally, ADR 0047). */
  async datasetAll(dataset: DatasetId): Promise<DatasetRow[]> {
    const t = this.h.t.siteDatasets;
    return this.h.db.select().from(t).where(eq(t.dataset, dataset));
  }

  /** Dataset rows for these domains (callers pass each domain plus its parents). */
  async datasetRows(domains: string[]): Promise<DatasetRow[]> {
    const t = this.h.t.siteDatasets;
    const out: DatasetRow[] = [];
    const uniq = [...new Set(domains)];
    for (let i = 0; i < uniq.length; i += 500)
      out.push(
        ...(await this.h.db
          .select()
          .from(t)
          .where(inArray(t.domain, uniq.slice(i, i + 500)))),
      );
    return out;
  }
}
