import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { HirzDb } from '@hirz/db';
import type { CatalogBreach } from '../breaches/parse.ts';
import type { NewBreach } from '../breaches/match.ts';
import type { BreachRow } from './identities.ts';

export const breachId = (provider: string, key: string) => `${provider}:${key}`;

/** Public breach catalog (ADR 0011). */
export class BreachesRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t.breaches;
  }

  /** Upsert the catalog. Returns entries that weren't in the table before (stubs count as known). */
  async upsertCatalog(items: CatalogBreach[], now = Date.now()): Promise<NewBreach[]> {
    const t = this.t;
    const existing = new Set(
      (await this.h.db.select({ id: t.id }).from(t).where(eq(t.provider, 'hibp'))).map((r) => r.id),
    );
    const added: NewBreach[] = [];
    for (const b of items) {
      const id = breachId(b.provider, b.providerKey);
      const values = { ...b, syncedAt: now };
      await this.h.db
        .insert(t)
        .values({ id, ...values })
        .onConflictDoUpdate({ target: [t.provider, t.providerKey], set: values });
      if (!existing.has(id)) added.push({ id, name: b.name, domain: b.domain, flags: b.flags });
    }
    return added;
  }

  /**
   * Resolve provider-reported names to catalog ids. HIBP names are looked up case-insensitively;
   * unknown names get a stub row (no data classes) under `stubProvider` so nothing is invented.
   */
  async resolveNames(
    names: string[],
    /** 'hibp', 'xposedornot' or a plugin provider id (ADR 0044). */
    stubProvider: string,
    now = Date.now(),
  ): Promise<string[]> {
    if (names.length === 0) return [];
    const t = this.t;
    const lower = [...new Set(names.map((n) => n.toLowerCase()))];
    const found = await this.h.db
      .select({ id: t.id, name: t.name, provider: t.provider })
      .from(t)
      .where(and(inArray(sql`lower(${t.name})`, lower), inArray(t.provider, ['hibp', stubProvider])));
    const byName = new Map<string, string>();
    // Prefer the HIBP entry when both exist.
    const ordered = [
      ...found.filter((f) => f.provider !== 'hibp'),
      ...found.filter((f) => f.provider === 'hibp'),
    ];
    for (const f of ordered) byName.set(f.name.toLowerCase(), f.id);
    const ids: string[] = [];
    for (const n of names) {
      let id = byName.get(n.toLowerCase());
      if (!id) {
        id = breachId(stubProvider, n);
        await this.h.db
          .insert(t)
          .values({
            id,
            provider: stubProvider,
            providerKey: n,
            name: n,
            title: n,
            domain: null,
            breachDate: null,
            addedDate: null,
            modifiedDate: null,
            pwnCount: null,
            dataClasses: [],
            flags: {},
            description: null,
            syncedAt: now,
          })
          .onConflictDoNothing();
        byName.set(n.toLowerCase(), id);
      }
      ids.push(id);
    }
    return [...new Set(ids)];
  }

  /** Catalog breaches that name a domain (account rows show the ones matching their site). */
  async withDomain(): Promise<Pick<BreachRow, 'name' | 'title' | 'domain' | 'breachDate' | 'flags'>[]> {
    const t = this.t;
    return this.h.db
      .select({ name: t.name, title: t.title, domain: t.domain, breachDate: t.breachDate, flags: t.flags })
      .from(t)
      .where(isNotNull(t.domain));
  }

  async count(): Promise<number> {
    const [r] = await this.h.db.select({ n: sql<number>`count(*)` }).from(this.t);
    return Number(r?.n ?? 0);
  }
}
