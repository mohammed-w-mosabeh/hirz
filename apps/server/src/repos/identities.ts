import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { newId, type HirzDb, type sqliteSchema } from '@hirz/db';
import type { BreachStatus } from '@hirz/shared';

export type IdentityRow = typeof sqliteSchema.identities.$inferSelect;
export type BreachRow = typeof sqliteSchema.breaches.$inferSelect;
export type IdentityBreachRow = typeof sqliteSchema.identityBreaches.$inferSelect;

export const identityAad = (id: string) => ({ table: 'identities', column: 'value_enc', rowId: id });

export class IdentityExistsError extends Error {}

/** Identities and their breach links. Callers pass the owning user id on every user-facing read. */
export class IdentitiesRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t;
  }

  async insert(row: IdentityRow): Promise<void> {
    try {
      await this.h.db.insert(this.t.identities).values(row);
    } catch (e) {
      if (/unique|duplicate/i.test(String((e as Error).message) + String((e as { code?: string }).code))) {
        throw new IdentityExistsError();
      }
      throw e;
    }
  }

  async forUser(userId: string): Promise<IdentityRow[]> {
    const t = this.t.identities;
    return this.h.db.select().from(t).where(eq(t.userId, userId)).orderBy(asc(t.createdAt));
  }

  /** Any user's identity (jobs only). */
  async byId(id: string): Promise<IdentityRow | undefined> {
    const t = this.t.identities;
    const [row] = await this.h.db.select().from(t).where(eq(t.id, id)).limit(1);
    return row;
  }

  async ownedBy(userId: string, id: string): Promise<IdentityRow | undefined> {
    const t = this.t.identities;
    const [row] = await this.h.db
      .select()
      .from(t)
      .where(and(eq(t.id, id), eq(t.userId, userId)))
      .limit(1);
    return row;
  }

  async update(
    id: string,
    patch: Partial<
      Pick<
        IdentityRow,
        | 'label'
        | 'monitor'
        | 'lastCheckedAt'
        | 'lastCheckProvider'
        | 'lastCheckError'
        | 'stealerCheckedAt'
        | 'stealerCheckProvider'
        | 'stealerCheckError'
      >
    >,
  ): Promise<void> {
    await this.h.db.update(this.t.identities).set(patch).where(eq(this.t.identities.id, id));
  }

  async delete(id: string): Promise<void> {
    await this.h.db.delete(this.t.identities).where(eq(this.t.identities.id, id));
  }

  /** Monitored identities, ids only (for the scheduler). */
  async monitoredIds(): Promise<string[]> {
    const t = this.t.identities;
    // Only emails are checked against breach providers; phones never leave the server (ADR 0013).
    const rows = await this.h.db
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.monitor, true), eq(t.type, 'email')));
    return rows.map((r) => r.id);
  }

  /** Link breaches to an identity; returns the ids of links that are new. */
  async linkBreaches(
    identityId: string,
    breachIds: string[],
    provider: string,
    now = Date.now(),
  ): Promise<string[]> {
    const added: string[] = [];
    for (const breachId of breachIds) {
      const id = newId('ibr');
      const rows = await this.h.db
        .insert(this.t.identityBreaches)
        .values({
          id,
          identityId,
          breachId,
          provider,
          firstSeen: now,
          status: 'open',
          resolvedAt: null,
          history: [{ status: 'open', at: now }],
        })
        .onConflictDoNothing()
        .returning({ id: this.t.identityBreaches.id });
      if (rows[0]) added.push(rows[0].id);
    }
    return added;
  }

  /** A user's identity-breach links joined with the catalog entry. */
  async breachesForUser(
    userId: string,
    status?: BreachStatus,
  ): Promise<{ link: IdentityBreachRow; breach: BreachRow }[]> {
    const { identities: i, identityBreaches: ib, breaches: b } = this.t;
    const conds = [eq(i.userId, userId)];
    if (status) conds.push(eq(ib.status, status));
    const rows = await this.h.db
      .select({ link: ib, breach: b })
      .from(ib)
      .innerJoin(i, eq(ib.identityId, i.id))
      .innerJoin(b, eq(ib.breachId, b.id))
      .where(and(...conds));
    return rows.sort(
      (x, y) =>
        (y.breach.breachDate ?? '').localeCompare(x.breach.breachDate ?? '') ||
        y.link.firstSeen - x.link.firstSeen,
    );
  }

  async openCounts(identityIds: string[]): Promise<Map<string, number>> {
    if (identityIds.length === 0) return new Map();
    const ib = this.t.identityBreaches;
    const rows = await this.h.db
      .select({ id: ib.identityId, n: sql<number>`count(*)` })
      .from(ib)
      .where(and(inArray(ib.identityId, identityIds), eq(ib.status, 'open')))
      .groupBy(ib.identityId);
    return new Map(rows.map((r) => [r.id, Number(r.n)]));
  }

  async linkOwnedBy(userId: string, linkId: string): Promise<IdentityBreachRow | undefined> {
    const { identities: i, identityBreaches: ib } = this.t;
    const [row] = await this.h.db
      .select({ link: ib })
      .from(ib)
      .innerJoin(i, eq(ib.identityId, i.id))
      .where(and(eq(ib.id, linkId), eq(i.userId, userId)))
      .limit(1);
    return row?.link;
  }

  async setLinkStatus(link: IdentityBreachRow, status: BreachStatus, now = Date.now()): Promise<void> {
    if (link.status === status) return;
    await this.h.db
      .update(this.t.identityBreaches)
      .set({
        status,
        resolvedAt: status === 'resolved' ? now : null,
        history: [...link.history, { status, at: now }].slice(-50),
      })
      .where(eq(this.t.identityBreaches.id, link.id));
  }
}
