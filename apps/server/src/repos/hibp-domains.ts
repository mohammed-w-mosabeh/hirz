import { eq, inArray } from 'drizzle-orm';
import { decrypt, encrypt } from '@hirz/crypto';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type DomainResultRow = typeof sqliteSchema.hibpDomainResults.$inferSelect;
export interface DomainData {
  breaches: Record<string, string[]>;
  stealer?: Record<string, string[]>;
}

const aad = (domain: string) => ({ table: 'hibp_domain_results', column: 'data_enc', rowId: domain });

/** HIBP domain search results (ADR 0023). Instance data, encrypted under the settings key. */
export class HibpDomainsRepo {
  private readonly h: HirzDb;
  private readonly key: Uint8Array;
  constructor(h: HirzDb, settingsKey: Uint8Array) {
    this.h = h;
    this.key = settingsKey;
  }
  private get t() {
    return this.h.t.hibpDomainResults;
  }

  async all(): Promise<DomainResultRow[]> {
    return this.h.db.select().from(this.t).orderBy(this.t.domain);
  }

  async get(domain: string): Promise<DomainResultRow | undefined> {
    const [row] = await this.h.db.select().from(this.t).where(eq(this.t.domain, domain)).limit(1);
    return row;
  }

  async read(row: DomainResultRow): Promise<DomainData | null> {
    if (!row.dataEnc) return null;
    return JSON.parse(
      new TextDecoder().decode(await decrypt(this.key, row.dataEnc, aad(row.domain))),
    ) as DomainData;
  }

  async save(domain: string, data: DomainData, now = Date.now()): Promise<void> {
    const pairs = (m: Record<string, string[]> | undefined) =>
      Object.values(m ?? {}).reduce((s, v) => s + v.length, 0);
    const aliases = new Set([...Object.keys(data.breaches), ...Object.keys(data.stealer ?? {})]).size;
    const row = {
      checkedAt: now,
      error: null,
      aliases,
      breachPairs: pairs(data.breaches),
      stealerPairs: pairs(data.stealer),
      dataEnc: Buffer.from(await encrypt(this.key, JSON.stringify(data), aad(domain))),
    };
    if (await this.get(domain)) await this.h.db.update(this.t).set(row).where(eq(this.t.domain, domain));
    else await this.h.db.insert(this.t).values({ domain, createdAt: now, ...row });
  }

  async setError(domain: string, error: string, now = Date.now()): Promise<void> {
    if (await this.get(domain))
      await this.h.db.update(this.t).set({ error }).where(eq(this.t.domain, domain));
    else
      await this.h.db.insert(this.t).values({
        domain,
        checkedAt: null,
        error,
        aliases: 0,
        breachPairs: 0,
        stealerPairs: 0,
        dataEnc: null,
        createdAt: now,
      });
  }

  async deleteExcept(keep: string[]): Promise<void> {
    const gone = (await this.all()).map((r) => r.domain).filter((d) => !keep.includes(d));
    if (gone.length) await this.h.db.delete(this.t).where(inArray(this.t.domain, gone));
  }
}
