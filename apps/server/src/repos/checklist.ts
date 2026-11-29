import { eq } from 'drizzle-orm';
import { newId, type HirzDb, type sqliteSchema } from '@hirz/db';

export type ChecklistProgressRow = typeof sqliteSchema.checklistProgress.$inferSelect;

/** Checklist answers per user (ADR 0015). */
export class ChecklistRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }

  async forUser(userId: string): Promise<Map<string, ChecklistProgressRow>> {
    const t = this.h.t.checklistProgress;
    const rows = await this.h.db.select().from(t).where(eq(t.userId, userId));
    return new Map(rows.map((r) => [r.itemKey, r]));
  }

  async set(
    userId: string,
    itemKey: string,
    state: ChecklistProgressRow['state'],
    now = Date.now(),
  ): Promise<void> {
    const t = this.h.t.checklistProgress;
    await this.h.db
      .insert(t)
      .values({ id: newId('chk'), userId, itemKey, state, updatedAt: now })
      .onConflictDoUpdate({ target: [t.userId, t.itemKey], set: { state, updatedAt: now } });
  }
}
