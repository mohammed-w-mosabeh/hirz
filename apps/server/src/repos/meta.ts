import { eq } from 'drizzle-orm';
import type { HirzDb } from '@hirz/db';

export const META = {
  kekCheck: 'kek_check',
  setupComplete: 'setup.complete',
  keyBackupConfirmedAt: 'master_key.backup_confirmed_at',
  keyGenerated: 'master_key.generated',
  providersReviewed: 'providers.reviewed_at',
} as const;

export class MetaRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  async get(key: string): Promise<string | undefined> {
    const t = this.h.t.appMeta;
    const [row] = await this.h.db.select().from(t).where(eq(t.key, key)).limit(1);
    return row?.value;
  }
  async set(key: string, value: string): Promise<void> {
    const t = this.h.t.appMeta;
    const updatedAt = Date.now();
    await this.h.db
      .insert(t)
      .values({ key, value, updatedAt })
      .onConflictDoUpdate({ target: t.key, set: { value, updatedAt } });
  }
}
