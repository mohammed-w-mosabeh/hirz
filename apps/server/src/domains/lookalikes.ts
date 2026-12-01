import { and, eq } from 'drizzle-orm';
import { newId, type HirzDb, type sqliteSchema } from '@hirz/db';
import { HirzError, type LookalikeHit } from '@hirz/shared';
import type { Egress } from '../egress/egress.ts';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import type { AccountsRepo } from '../repos/accounts.ts';
import type { DomainRow, DomainsRepo } from '../repos/domains.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import type { UsersRepo } from '../repos/users.ts';
import { permutations } from './lookalike.ts';

/** Lookalike monitoring (ADR 0025 amendment 2.7c). */

export type HitRow = typeof sqliteSchema.lookalikeHits.$inferSelect;
export const JOB_LOOKALIKE_SCAN = 'lookalike-scan';
const DAY = 86_400_000;
const CONCURRENCY = 8;
const MAX_PROVIDER_TARGETS = 10;

export interface LookalikeDeps {
  h: HirzDb;
  egress: Egress;
  providers: ProvidersRepo;
  domains: DomainsRepo;
  accounts: AccountsRepo;
  users: UsersRepo;
  /** Users who can see a domain. */
  viewers: (row: DomainRow) => Promise<string[]>;
  notify?: (userIds: string[], key: string) => Promise<void>;
}

const toApi = (r: HitRow): LookalikeHit => ({
  id: r.id,
  target: r.target,
  candidate: r.candidate,
  technique: r.technique,
  hasA: r.hasA,
  hasMx: r.hasMx,
  firstSeen: r.firstSeen,
  lastSeen: r.lastSeen,
});

export class LookalikeService {
  private readonly d: LookalikeDeps;
  constructor(d: LookalikeDeps) {
    this.d = d;
  }
  private get t() {
    return this.d.h.t.lookalikeHits;
  }

  async enabled(): Promise<boolean> {
    return this.d.egress.enabled && !!(await this.d.providers.get('lookalike_watch'))?.enabled;
  }

  /** Registered (NS exists) candidates with A or MX records. */
  private async resolve(target: string) {
    const cands = permutations(target);
    const found: { name: string; technique: string; hasA: boolean; hasMx: boolean }[] = [];
    const dns = (n: string, t: 'NS' | 'A' | 'MX') => this.d.egress.dns('lookalike_watch', n, t);
    let next = 0;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        for (let i = next++; i < cands.length; i = next++) {
          const c = cands[i]!;
          if ((await dns(c.name, 'NS')).status !== 'ok') continue;
          const [a, mx] = await Promise.all([dns(c.name, 'A'), dns(c.name, 'MX')]);
          if (a.status === 'ok' || mx.status === 'ok')
            found.push({
              name: c.name,
              technique: c.technique,
              hasA: a.status === 'ok',
              hasMx: mx.status === 'ok',
            });
        }
      }),
    );
    return found;
  }

  /** Scan one target; returns the hits that weren't active before. */
  private async scan(ownerType: 'domain' | 'user', ownerId: string, target: string, now: number) {
    const found = await this.resolve(target);
    const existing = await this.d.h.db
      .select()
      .from(this.t)
      .where(and(eq(this.t.ownerType, ownerType), eq(this.t.ownerId, ownerId), eq(this.t.target, target)));
    const byName = new Map(existing.map((r) => [r.candidate, r]));
    const fresh: HitRow[] = [];
    for (const f of found) {
      const cur = byName.get(f.name);
      if (cur) {
        await this.d.h.db
          .update(this.t)
          .set({ hasA: f.hasA, hasMx: f.hasMx, active: true, lastSeen: now })
          .where(eq(this.t.id, cur.id));
        if (!cur.active) fresh.push(cur);
      } else {
        const row: HitRow = {
          id: newId('lkh'),
          ownerType,
          ownerId,
          target,
          candidate: f.name,
          technique: f.technique,
          hasA: f.hasA,
          hasMx: f.hasMx,
          active: true,
          firstSeen: now,
          lastSeen: now,
        };
        await this.d.h.db.insert(this.t).values(row);
        fresh.push(row);
      }
    }
    const seen = new Set(found.map((f) => f.name));
    for (const r of existing)
      if (r.active && !seen.has(r.candidate))
        await this.d.h.db.update(this.t).set({ active: false }).where(eq(this.t.id, r.id));
    return fresh;
  }

  /** An owned domain. The first scan is the baseline: what already exists doesn't alert. */
  async scanDomain(id: string, now = Date.now()): Promise<number> {
    const row = await this.d.domains.get(id);
    if (!row || !(await this.enabled())) return 0;
    const fresh = await this.scan('domain', row.id, row.name, now);
    const baseline = row.lookalikeCheckedAt === null;
    await this.d.domains.update(row.id, { lookalikeCheckedAt: now });
    if (!baseline && fresh.length)
      await this.d.notify?.(
        await this.d.viewers(row),
        `${row.id}:${fresh.map((f) => f.candidate).join(',')}`,
      );
    return fresh.length;
  }

  /** The user's critical providers (opt-in): alerts only, no findings (they can't fix someone else's domain). */
  async providerTargets(userId: string): Promise<string[]> {
    const accounts = await this.d.accounts.forUser(userId);
    return [
      ...new Set(accounts.filter((a) => a.tier === 'critical' && a.status === 'active').map((a) => a.domain)),
    ]
      .sort()
      .slice(0, MAX_PROVIDER_TARGETS);
  }

  async scanProviders(userId: string, now = Date.now()): Promise<number> {
    const u = await this.d.users.byId(userId);
    if (!u || u.settingsJson.lookalikeProviders !== true || !(await this.enabled())) return 0;
    const baseline = typeof u.settingsJson.lookalikeAt !== 'number';
    let fresh: HitRow[] = [];
    for (const target of await this.providerTargets(userId))
      fresh = fresh.concat(await this.scan('user', userId, target, now));
    await this.d.users.update(userId, { settingsJson: { ...u.settingsJson, lookalikeAt: now } });
    if (!baseline && fresh.length)
      await this.d.notify?.([userId], `${userId}:${fresh.map((f) => f.candidate).join(',')}`);
    return fresh.length;
  }

  async setProviderWatch(userId: string, on: boolean): Promise<void> {
    const u = await this.d.users.byId(userId);
    if (!u) throw new HirzError('not_found');
    const { lookalikeAt: _at, ...rest } = u.settingsJson;
    // Turning it off forgets the baseline and the hits, so turning it on again starts quietly.
    await this.d.users.update(userId, { settingsJson: { ...rest, lookalikeProviders: on } });
    if (!on)
      await this.d.h.db.delete(this.t).where(and(eq(this.t.ownerType, 'user'), eq(this.t.ownerId, userId)));
  }

  async hits(ownerType: 'domain' | 'user', ownerId: string): Promise<LookalikeHit[]> {
    const rows = await this.d.h.db
      .select()
      .from(this.t)
      .where(and(eq(this.t.ownerType, ownerType), eq(this.t.ownerId, ownerId), eq(this.t.active, true)));
    return rows.sort((a, b) => a.candidate.localeCompare(b.candidate)).map(toApi);
  }

  /** Active lookalikes of the given owned domains (for findings). */
  async activeForDomains(ids: string[]): Promise<HitRow[]> {
    const out: HitRow[] = [];
    for (const id of ids) {
      out.push(
        ...(await this.d.h.db
          .select()
          .from(this.t)
          .where(and(eq(this.t.ownerType, 'domain'), eq(this.t.ownerId, id), eq(this.t.active, true)))),
      );
    }
    return out;
  }

  async deleteForDomain(id: string): Promise<void> {
    await this.d.h.db.delete(this.t).where(and(eq(this.t.ownerType, 'domain'), eq(this.t.ownerId, id)));
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_LOOKALIKE_SCAN]: async (job) => {
      const p = job.payload as { domainId?: unknown; userId?: unknown };
      if (typeof p.domainId === 'string') await this.scanDomain(p.domainId);
      else if (typeof p.userId === 'string') await this.scanProviders(p.userId);
    },
  };

  /** Daily per owned domain, and per user who opted in to provider watching (PLAN job list). */
  readonly schedules: Schedule[] = [
    async (now) => {
      if (!(await this.enabled())) return [];
      const day = Math.floor(now / DAY);
      const domains = (await this.d.domains.all()).map((r) => ({
        kind: JOB_LOOKALIKE_SCAN,
        payload: { domainId: r.id },
        dedupeKey: `${JOB_LOOKALIKE_SCAN}:${r.id}:d${day}`,
      }));
      const users = (
        await this.d.h.db
          .select({ id: this.d.h.t.users.id, s: this.d.h.t.users.settingsJson })
          .from(this.d.h.t.users)
      )
        .filter((u) => u.s.lookalikeProviders === true)
        .map((u) => ({
          kind: JOB_LOOKALIKE_SCAN,
          payload: { userId: u.id },
          dedupeKey: `${JOB_LOOKALIKE_SCAN}:${u.id}:d${day}`,
        }));
      return [...domains, ...users];
    },
  ];
}
