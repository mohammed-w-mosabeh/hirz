import { and, desc, eq, inArray } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type DrillRow = typeof sqliteSchema.recoveryDrills.$inferSelect;

/** Recovery drills (ADR 0022). Every read passes the owning user id. */
export class DrillsRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t.recoveryDrills;
  }

  /** Newest first. */
  async forUser(userId: string): Promise<DrillRow[]> {
    const t = this.t;
    return this.h.db.select().from(t).where(eq(t.userId, userId)).orderBy(desc(t.createdAt), desc(t.id));
  }

  async ownedBy(userId: string, id: string): Promise<DrillRow | undefined> {
    const t = this.t;
    const [row] = await this.h.db
      .select()
      .from(t)
      .where(and(eq(t.id, id), eq(t.userId, userId)))
      .limit(1);
    return row;
  }

  async insert(rows: DrillRow[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 300) await this.h.db.insert(this.t).values(rows.slice(i, i + 300));
  }

  async update(
    id: string,
    patch: Partial<Pick<DrillRow, 'dueAt' | 'completedAt' | 'result'>>,
  ): Promise<void> {
    await this.h.db.update(this.t).set(patch).where(eq(this.t.id, id));
  }

  async delete(ids: string[]): Promise<void> {
    for (let i = 0; i < ids.length; i += 500)
      await this.h.db.delete(this.t).where(inArray(this.t.id, ids.slice(i, i + 500)));
  }
}
