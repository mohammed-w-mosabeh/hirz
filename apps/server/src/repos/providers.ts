import { eq } from 'drizzle-orm';
import { decrypt, encrypt } from '@hirz/crypto';
import type { HirzDb } from '@hirz/db';

export interface ProviderSettingRow {
  provider: string;
  enabled: boolean;
  apiKeyEnc: Buffer | null;
  lastUsedAt: number | null;
  lastError: string | null;
}

const aad = (provider: string) => ({ table: 'provider_settings', column: 'api_key_enc', rowId: provider });

/** Instance-wide provider settings. API keys are encrypted under the settings key, bound to the provider. */
export class ProvidersRepo {
  private readonly h: HirzDb;
  private readonly key: Uint8Array;
  constructor(h: HirzDb, settingsKey: Uint8Array) {
    this.h = h;
    this.key = settingsKey;
  }

  async all(): Promise<Map<string, ProviderSettingRow>> {
    const rows = await this.h.db.select().from(this.h.t.providerSettings);
    return new Map(rows.map((r) => [r.provider, r]));
  }

  async get(provider: string): Promise<ProviderSettingRow | undefined> {
    const t = this.h.t.providerSettings;
    const [row] = await this.h.db.select().from(t).where(eq(t.provider, provider)).limit(1);
    return row;
  }

  async apiKey(provider: string): Promise<string | undefined> {
    const row = await this.get(provider);
    if (!row?.apiKeyEnc) return undefined;
    return new TextDecoder().decode(await decrypt(this.key, row.apiKeyEnc, aad(provider)));
  }

  /** `apiKey`: string sets, null clears, undefined keeps. */
  async update(
    provider: string,
    change: { enabled?: boolean; apiKey?: string | null },
    actor: string,
  ): Promise<void> {
    const t = this.h.t.providerSettings;
    const existing = await this.get(provider);
    const apiKeyEnc =
      change.apiKey === undefined
        ? (existing?.apiKeyEnc ?? null)
        : change.apiKey === null
          ? null
          : Buffer.from(await encrypt(this.key, change.apiKey, aad(provider)));
    const values = {
      enabled: change.enabled ?? existing?.enabled ?? false,
      apiKeyEnc,
      updatedAt: Date.now(),
      updatedBy: actor,
    };
    await this.h.db
      .insert(t)
      .values({ provider, ...values })
      .onConflictDoUpdate({ target: t.provider, set: values });
  }

  /** Record the outcome of a call for the Privacy page. Only a short error code is stored. */
  async recordUse(provider: string, error: string | null): Promise<void> {
    const t = this.h.t.providerSettings;
    await this.h.db
      .update(t)
      .set({ lastUsedAt: Date.now(), lastError: error })
      .where(eq(t.provider, provider));
  }
}
