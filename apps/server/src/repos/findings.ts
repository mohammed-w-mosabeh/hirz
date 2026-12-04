import { and, asc, eq, gte, inArray, isNotNull, lt } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type FindingRow = typeof sqliteSchema.findings.$inferSelect;
export type TaskRow = typeof sqliteSchema.tasks.$inferSelect;
export type SnapshotRow = typeof sqliteSchema.scoreSnapshots.$inferSelect;

/** Findings, tasks and score snapshots (ADR 0014). Owner = user until households (Phase 2). */
export class FindingsRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t;
  }

  async forUser(userId: string): Promise<FindingRow[]> {
    const t = this.t.findings;
    return this.h.db
      .select()
      .from(t)
      .where(and(eq(t.ownerType, 'user'), eq(t.ownerId, userId)))
      .orderBy(asc(t.firstSeen), asc(t.id));
  }

  async ownedBy(userId: string, id: string): Promise<FindingRow | undefined> {
    const t = this.t.findings;
    const [row] = await this.h.db
      .select()
      .from(t)
      .where(and(eq(t.id, id), eq(t.ownerType, 'user'), eq(t.ownerId, userId)))
      .limit(1);
    return row;
  }

  async insert(rows: FindingRow[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 200)
      await this.h.db
        .insert(this.t.findings)
        .values(rows.slice(i, i + 200))
        .onConflictDoNothing();
  }

  async update(id: string, patch: Partial<Omit<FindingRow, 'id' | 'ownerType' | 'ownerId'>>): Promise<void> {
    await this.h.db.update(this.t.findings).set(patch).where(eq(this.t.findings.id, id));
  }

  async deleteIds(ids: string[]): Promise<void> {
    const t = this.t.findings;
    for (let i = 0; i < ids.length; i += 500)
      await this.h.db.delete(t).where(inArray(t.id, ids.slice(i, i + 500)));
  }

  /** Users that have anything worth snapshotting (nightly job). */
  async userIds(): Promise<string[]> {
    return (await this.h.db.select({ id: this.t.users.id }).from(this.t.users)).map((r) => r.id);
  }

  // ---- Tasks ----

  async tasks(userId: string): Promise<TaskRow[]> {
    const t = this.t.tasks;
    return this.h.db.select().from(t).where(eq(t.userId, userId)).orderBy(asc(t.createdAt), asc(t.id));
  }

  async taskOwnedBy(userId: string, id: string): Promise<TaskRow | undefined> {
    const t = this.t.tasks;
    const [row] = await this.h.db
      .select()
      .from(t)
      .where(and(eq(t.id, id), eq(t.userId, userId)))
      .limit(1);
    return row;
  }

  async insertTasks(rows: TaskRow[]): Promise<void> {
    if (rows.length) await this.h.db.insert(this.t.tasks).values(rows);
  }

  async updateTask(id: string, patch: Partial<Omit<TaskRow, 'id' | 'userId'>>): Promise<void> {
    await this.h.db.update(this.t.tasks).set(patch).where(eq(this.t.tasks.id, id));
  }

  /** Completion times of done tasks since `from` (heatmap, streak). */
  async completedSince(userId: string, from: number): Promise<{ at: number; findingId: string }[]> {
    const t = this.t.tasks;
    const rows = await this.h.db
      .select({ at: t.completedAt, findingId: t.findingId })
      .from(t)
      .where(
        and(eq(t.userId, userId), eq(t.status, 'done'), isNotNull(t.completedAt), gte(t.completedAt, from)),
      );
    return rows.map((r) => ({ at: r.at!, findingId: r.findingId }));
  }

  async resolvedSince(userId: string, from: number): Promise<{ at: number; id: string }[]> {
    const t = this.t.findings;
    const rows = await this.h.db
      .select({ at: t.resolvedAt, id: t.id })
      .from(t)
      .where(
        and(
          eq(t.ownerType, 'user'),
          eq(t.ownerId, userId),
          eq(t.status, 'resolved'),
          isNotNull(t.resolvedAt),
          gte(t.resolvedAt, from),
        ),
      );
    return rows.map((r) => ({ at: r.at!, id: r.id }));
  }

  // ---- Snapshots ----

  async upsertSnapshot(row: SnapshotRow): Promise<void> {
    const t = this.t.scoreSnapshots;
    const { id: _id, ...set } = row;
    await this.h.db
      .insert(t)
      .values(row)
      .onConflictDoUpdate({ target: [t.ownerType, t.ownerId, t.date], set });
  }

  async snapshots(
    ownerId: string,
    fromDate: string,
    toDate: string,
    ownerType: 'user' | 'household' = 'user',
  ): Promise<SnapshotRow[]> {
    const t = this.t.scoreSnapshots;
    return this.h.db
      .select()
      .from(t)
      .where(
        and(eq(t.ownerType, ownerType), eq(t.ownerId, ownerId), gte(t.date, fromDate), lt(t.date, toDate)),
      )
      .orderBy(asc(t.date));
  }
}
