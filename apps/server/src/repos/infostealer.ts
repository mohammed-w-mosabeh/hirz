import { and, desc, eq } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type InfostealerHitRow = typeof sqliteSchema.infostealerHits.$inferSelect;

export const hitDetailsAad = (id: string) => ({
  table: 'infostealer_hits',
  column: 'details_enc',
  rowId: id,
});

/** Infostealer hits (ADR 0023). User-facing reads pass the owning user id. */
export class InfostealerRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t.infostealerHits;
  }

  async forUser(userId: string): Promise<InfostealerHitRow[]> {
    const t = this.t;
    return this.h.db.select().from(t).where(eq(t.userId, userId)).orderBy(desc(t.firstSeen), desc(t.id));
  }

  async forIdentity(identityId: string): Promise<InfostealerHitRow[]> {
    const t = this.t;
    return this.h.db.select().from(t).where(eq(t.identityId, identityId));
  }

  async ownedBy(userId: string, id: string): Promise<InfostealerHitRow | undefined> {
    const t = this.t;
    const [row] = await this.h.db
      .select()
      .from(t)
      .where(and(eq(t.id, id), eq(t.userId, userId)))
      .limit(1);
    return row;
  }

  async insert(row: InfostealerHitRow): Promise<void> {
    await this.h.db.insert(this.t).values(row);
  }

  async update(
    id: string,
    patch: Partial<Omit<InfostealerHitRow, 'id' | 'userId' | 'identityId'>>,
  ): Promise<void> {
    await this.h.db.update(this.t).set(patch).where(eq(this.t.id, id));
  }

  /** User status change, with history (open / acknowledged / resolved). */
  async setStatus(
    row: InfostealerHitRow,
    status: InfostealerHitRow['status'],
    now = Date.now(),
  ): Promise<void> {
    if (row.status === status) return;
    await this.update(row.id, {
      status,
      resolvedAt: status === 'resolved' ? now : null,
      history: [...row.history, { status, at: now }],
    });
  }
}
