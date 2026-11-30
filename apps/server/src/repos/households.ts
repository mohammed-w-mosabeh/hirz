import { createHash } from 'node:crypto';
import { and, asc, eq, gt, isNull, lt } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type HouseholdRow = typeof sqliteSchema.households.$inferSelect;
export type MemberRow = typeof sqliteSchema.householdMembers.$inferSelect;
export type InviteRow = typeof sqliteSchema.invites.$inferSelect;
/** Only SHA-256(token) is stored (ADR 0019). */
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const inviteEmailAad = (id: string) => ({ table: 'invites', column: 'email_enc', rowId: id });

/** Households, memberships and invites (ADR 0019). Authorization is the caller's job. */
export class HouseholdsRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t;
  }

  async byId(id: string): Promise<HouseholdRow | undefined> {
    const t = this.t.households;
    const [row] = await this.h.db.select().from(t).where(eq(t.id, id)).limit(1);
    return row;
  }
  async insert(row: HouseholdRow): Promise<void> {
    await this.h.db.insert(this.t.households).values(row);
  }
  async update(id: string, patch: Partial<Omit<HouseholdRow, 'id'>>): Promise<void> {
    const t = this.t.households;
    await this.h.db.update(t).set(patch).where(eq(t.id, id));
  }
  async delete(id: string): Promise<void> {
    const t = this.t.households;
    await this.h.db.delete(t).where(eq(t.id, id));
  }
  async all(): Promise<HouseholdRow[]> {
    return this.h.db.select().from(this.t.households);
  }

  async membership(userId: string): Promise<MemberRow | undefined> {
    const t = this.t.householdMembers;
    const [row] = await this.h.db.select().from(t).where(eq(t.userId, userId)).limit(1);
    return row;
  }
  async members(householdId: string): Promise<MemberRow[]> {
    const t = this.t.householdMembers;
    return this.h.db.select().from(t).where(eq(t.householdId, householdId)).orderBy(asc(t.joinedAt));
  }
  async addMember(row: MemberRow): Promise<void> {
    await this.h.db.insert(this.t.householdMembers).values(row);
  }
  async updateMember(userId: string, patch: Partial<Omit<MemberRow, 'userId' | 'householdId'>>) {
    const t = this.t.householdMembers;
    await this.h.db.update(t).set(patch).where(eq(t.userId, userId));
  }
  async removeMember(userId: string): Promise<void> {
    const t = this.t.householdMembers;
    await this.h.db.delete(t).where(eq(t.userId, userId));
  }

  async invite(id: string): Promise<InviteRow | undefined> {
    const t = this.t.invites;
    const [row] = await this.h.db.select().from(t).where(eq(t.id, id)).limit(1);
    return row;
  }
  async inviteByTokenHash(tokenHash: string): Promise<InviteRow | undefined> {
    const t = this.t.invites;
    const [row] = await this.h.db.select().from(t).where(eq(t.tokenHash, tokenHash)).limit(1);
    return row;
  }
  async pendingInvites(householdId: string, now: number): Promise<InviteRow[]> {
    const t = this.t.invites;
    return this.h.db
      .select()
      .from(t)
      .where(and(eq(t.householdId, householdId), isNull(t.acceptedAt), gt(t.expiresAt, now)))
      .orderBy(asc(t.createdAt));
  }
  async insertInvite(row: InviteRow): Promise<void> {
    await this.h.db.insert(this.t.invites).values(row);
  }
  async updateInvite(id: string, patch: Partial<Omit<InviteRow, 'id' | 'householdId'>>): Promise<void> {
    const t = this.t.invites;
    await this.h.db.update(t).set(patch).where(eq(t.id, id));
  }
  async deleteInvite(id: string): Promise<void> {
    const t = this.t.invites;
    await this.h.db.delete(t).where(eq(t.id, id));
  }
  /** Expired, never-accepted invites (cleanup job). */
  async deleteExpiredInvites(now: number): Promise<number> {
    const t = this.t.invites;
    const rows = await this.h.db
      .delete(t)
      .where(and(isNull(t.acceptedAt), lt(t.expiresAt, now)))
      .returning({ id: t.id });
    return rows.length;
  }
}
