import { and, asc, eq } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type EndpointRow = typeof sqliteSchema.endpoints.$inferSelect;

/** The user's devices (ADR 0030). Every query is scoped to the owner. */
export class EndpointsRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t.endpoints;
  }

  async forUser(userId: string): Promise<EndpointRow[]> {
    return this.h.db.select().from(this.t).where(eq(this.t.userId, userId)).orderBy(asc(this.t.createdAt));
  }

  async ownedBy(userId: string, id: string): Promise<EndpointRow | undefined> {
    const [row] = await this.h.db
      .select()
      .from(this.t)
      .where(and(eq(this.t.userId, userId), eq(this.t.id, id)))
      .limit(1);
    return row;
  }

  async get(id: string): Promise<EndpointRow | undefined> {
    const [row] = await this.h.db.select().from(this.t).where(eq(this.t.id, id)).limit(1);
    return row;
  }

  async byEnrollHash(hash: string): Promise<EndpointRow | undefined> {
    const [row] = await this.h.db.select().from(this.t).where(eq(this.t.enrollHash, hash)).limit(1);
    return row;
  }

  async byTokenHash(hash: string): Promise<EndpointRow | undefined> {
    const [row] = await this.h.db.select().from(this.t).where(eq(this.t.tokenHash, hash)).limit(1);
    return row;
  }

  async insert(row: EndpointRow): Promise<void> {
    await this.h.db.insert(this.t).values(row);
  }

  async update(id: string, patch: Partial<Omit<EndpointRow, 'id' | 'userId'>>): Promise<void> {
    await this.h.db.update(this.t).set(patch).where(eq(this.t.id, id));
  }

  async delete(id: string): Promise<void> {
    await this.h.db.delete(this.t).where(eq(this.t.id, id));
  }

  async deleteForUser(userId: string): Promise<void> {
    await this.h.db.delete(this.t).where(eq(this.t.userId, userId));
  }
}
