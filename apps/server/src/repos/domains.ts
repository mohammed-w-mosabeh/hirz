import { and, asc, eq, or } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type DomainRow = typeof sqliteSchema.domains.$inferSelect;

/** Owned domains (ADR 0025). Callers check access. */
export class DomainsRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t.domains;
  }

  /** Domains owned by this user or by this household. */
  async visible(userId: string, householdId: string | null): Promise<DomainRow[]> {
    const d = this.t;
    const mine = and(eq(d.ownerType, 'user'), eq(d.ownerId, userId));
    const where = householdId
      ? or(mine, and(eq(d.ownerType, 'household'), eq(d.ownerId, householdId)))
      : mine;
    return this.h.db.select().from(d).where(where).orderBy(asc(d.name));
  }

  async all(): Promise<DomainRow[]> {
    return this.h.db.select().from(this.t);
  }

  async get(id: string): Promise<DomainRow | undefined> {
    const [row] = await this.h.db.select().from(this.t).where(eq(this.t.id, id)).limit(1);
    return row;
  }

  async insert(row: DomainRow): Promise<void> {
    await this.h.db.insert(this.t).values(row);
  }

  async update(id: string, patch: Partial<Omit<DomainRow, 'id' | 'ownerType' | 'ownerId' | 'name'>>) {
    await this.h.db.update(this.t).set(patch).where(eq(this.t.id, id));
  }

  async delete(id: string): Promise<void> {
    await this.h.db.delete(this.t).where(eq(this.t.id, id));
  }
}
