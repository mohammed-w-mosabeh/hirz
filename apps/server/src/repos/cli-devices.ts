import { createHash } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type CliDeviceRow = typeof sqliteSchema.cliDevices.$inferSelect;
export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');

/** CLI devices (ADR 0020). Tokens are only ever stored as SHA-256. */
export class CliDevicesRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t.cliDevices;
  }
  async forUser(userId: string): Promise<CliDeviceRow[]> {
    return this.h.db.select().from(this.t).where(eq(this.t.userId, userId)).orderBy(asc(this.t.createdAt));
  }
  async ownedBy(userId: string, id: string): Promise<CliDeviceRow | undefined> {
    const [row] = await this.h.db
      .select()
      .from(this.t)
      .where(and(eq(this.t.id, id), eq(this.t.userId, userId)))
      .limit(1);
    return row;
  }
  async byEnrollHash(hash: string): Promise<CliDeviceRow | undefined> {
    const [row] = await this.h.db.select().from(this.t).where(eq(this.t.enrollHash, hash)).limit(1);
    return row;
  }
  async byTokenHash(hash: string): Promise<CliDeviceRow | undefined> {
    const [row] = await this.h.db.select().from(this.t).where(eq(this.t.tokenHash, hash)).limit(1);
    return row;
  }
  async insert(row: CliDeviceRow): Promise<void> {
    await this.h.db.insert(this.t).values(row);
  }
  async update(id: string, patch: Partial<Omit<CliDeviceRow, 'id' | 'userId'>>): Promise<void> {
    await this.h.db.update(this.t).set(patch).where(eq(this.t.id, id));
  }
  async delete(id: string): Promise<void> {
    await this.h.db.delete(this.t).where(eq(this.t.id, id));
  }
}
