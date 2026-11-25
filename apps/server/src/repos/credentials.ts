import { eq } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type PasskeyRow = typeof sqliteSchema.webauthnCredentials.$inferSelect;
export type PasswordRow = typeof sqliteSchema.passwordCredentials.$inferSelect;

export class CredentialsRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get pk() {
    return this.h.t.webauthnCredentials;
  }
  private get pw() {
    return this.h.t.passwordCredentials;
  }

  async passkeysFor(userId: string): Promise<PasskeyRow[]> {
    return this.h.db.select().from(this.pk).where(eq(this.pk.userId, userId));
  }
  async passkeyByCredentialId(credentialId: string): Promise<PasskeyRow | undefined> {
    const [r] = await this.h.db.select().from(this.pk).where(eq(this.pk.credentialId, credentialId)).limit(1);
    return r;
  }
  async addPasskey(row: PasskeyRow): Promise<void> {
    await this.h.db.insert(this.pk).values(row);
  }
  async touchPasskey(id: string, counter: number): Promise<void> {
    await this.h.db.update(this.pk).set({ counter, lastUsedAt: Date.now() }).where(eq(this.pk.id, id));
  }

  async passwordFor(userId: string): Promise<PasswordRow | undefined> {
    const [r] = await this.h.db.select().from(this.pw).where(eq(this.pw.userId, userId)).limit(1);
    return r;
  }
  async upsertPassword(userId: string, patch: Partial<Omit<PasswordRow, 'userId'>>): Promise<void> {
    const updatedAt = Date.now();
    await this.h.db
      .insert(this.pw)
      .values({ userId, ...patch, updatedAt })
      .onConflictDoUpdate({ target: this.pw.userId, set: { ...patch, updatedAt } });
  }

  /** A user can sign in if they have a passkey, or a password with verified TOTP. */
  async hasUsableCredential(userId: string): Promise<boolean> {
    if ((await this.passkeysFor(userId)).length > 0) return true;
    const pw = await this.passwordFor(userId);
    return !!(pw?.hashArgon2id && pw.totpEnabledAt);
  }
}
