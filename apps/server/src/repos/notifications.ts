import { and, asc, eq } from 'drizzle-orm';
import { newId, type HirzDb, type sqliteSchema } from '@hirz/db';

export type ChannelRow = typeof sqliteSchema.notificationChannels.$inferSelect;
export const channelAad = (id: string) => ({
  table: 'notification_channels',
  column: 'config_enc',
  rowId: id,
});

/** Notification channels and delivery log (ADR 0016). */
export class NotificationsRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t.notificationChannels;
  }

  async forUser(userId: string): Promise<ChannelRow[]> {
    const t = this.t;
    return this.h.db
      .select()
      .from(t)
      .where(and(eq(t.ownerType, 'user'), eq(t.ownerId, userId)))
      .orderBy(asc(t.createdAt));
  }

  /** Every channel (the digest schedule filters them). */
  async all(): Promise<ChannelRow[]> {
    return this.h.db.select().from(this.h.t.notificationChannels);
  }

  async byId(id: string): Promise<ChannelRow | undefined> {
    const [row] = await this.h.db.select().from(this.t).where(eq(this.t.id, id)).limit(1);
    return row;
  }

  async ownedBy(userId: string, id: string): Promise<ChannelRow | undefined> {
    const row = await this.byId(id);
    return row && row.ownerType === 'user' && row.ownerId === userId ? row : undefined;
  }

  async insert(row: ChannelRow): Promise<void> {
    await this.h.db.insert(this.t).values(row);
  }

  async update(id: string, patch: Partial<Omit<ChannelRow, 'id' | 'ownerType' | 'ownerId'>>): Promise<void> {
    await this.h.db.update(this.t).set(patch).where(eq(this.t.id, id));
  }

  async delete(id: string): Promise<void> {
    await this.h.db.delete(this.t).where(eq(this.t.id, id));
  }

  async log(channelId: string, event: string, severity: string, error: string | null, now = Date.now()) {
    await this.h.db.insert(this.h.t.notificationsLog).values({
      id: newId('ntl'),
      channelId,
      event,
      severity,
      status: error ? 'failed' : 'sent',
      error,
      createdAt: now,
    });
  }

  async logFor(channelId: string) {
    const t = this.h.t.notificationsLog;
    return this.h.db.select().from(t).where(eq(t.channelId, channelId)).orderBy(asc(t.createdAt));
  }
}
