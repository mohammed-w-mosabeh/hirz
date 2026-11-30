import { and, asc, eq, inArray } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type SecurityKeyRow = typeof sqliteSchema.securityKeys.$inferSelect;
export type KeyEnrollmentRow = typeof sqliteSchema.keyEnrollments.$inferSelect;

export const keyLocationAad = (id: string) => ({ table: 'security_keys', column: 'location_enc', rowId: id });

/** Security keys and their enrollments (ADR 0022). Every read passes the owning user id. */
export class SecurityKeysRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t.securityKeys;
  }
  private get e() {
    return this.h.t.keyEnrollments;
  }

  async forUser(userId: string): Promise<SecurityKeyRow[]> {
    const t = this.t;
    return this.h.db.select().from(t).where(eq(t.userId, userId)).orderBy(asc(t.addedAt), asc(t.id));
  }

  async ownedBy(userId: string, id: string): Promise<SecurityKeyRow | undefined> {
    const t = this.t;
    const [row] = await this.h.db
      .select()
      .from(t)
      .where(and(eq(t.id, id), eq(t.userId, userId)))
      .limit(1);
    return row;
  }

  async insert(row: SecurityKeyRow): Promise<void> {
    await this.h.db.insert(this.t).values(row);
  }

  async update(id: string, patch: Partial<Omit<SecurityKeyRow, 'id' | 'userId'>>): Promise<void> {
    await this.h.db.update(this.t).set(patch).where(eq(this.t.id, id));
  }

  async delete(id: string): Promise<void> {
    await this.h.db.delete(this.t).where(eq(this.t.id, id));
  }

  async enrollments(userId: string): Promise<KeyEnrollmentRow[]> {
    return this.h.db.select().from(this.e).where(eq(this.e.userId, userId));
  }

  /** Replace a key's enrollments. Callers check that the key and every account are the user's. */
  async setEnrollments(userId: string, keyId: string, accountIds: string[]): Promise<void> {
    const e = this.e;
    await this.h.db.delete(e).where(eq(e.keyId, keyId));
    const rows = [...new Set(accountIds)].map((accountId) => ({ keyId, accountId, userId }));
    for (let i = 0; i < rows.length; i += 300) await this.h.db.insert(e).values(rows.slice(i, i + 300));
  }

  /** A shared account changed owner (ADR 0019): the old owner's keys no longer apply. */
  async dropForAccounts(accountIds: string[]): Promise<void> {
    if (accountIds.length === 0) return;
    await this.h.db.delete(this.e).where(inArray(this.e.accountId, accountIds));
  }
}
