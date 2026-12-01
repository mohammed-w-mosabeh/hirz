import { and, eq, inArray } from 'drizzle-orm';
import type { HirzDb } from '@hirz/db';
import {
  HANDLE_CHECK_EVERY_MS,
  HANDLE_RE,
  HirzError,
  USERNAME_SITES,
  siteUrl,
  type HandleHitStatus,
  type HandleReport,
  type UsernameSite,
} from '@hirz/shared';
import { EgressError, type Egress } from '../egress/egress.ts';
import type { JobHandler } from '../jobs/worker.ts';
import type { JobQueue } from '../jobs/queue.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import { identityAad, type IdentitiesRepo } from '../repos/identities.ts';
import type { UserRow, UsersRepo } from '../repos/users.ts';

export const JOB_HANDLE_CHECK = 'handles.check';
const CONCURRENCY = 4;

export type Probe = 'found' | 'missing' | 'unknown';

/** Classify one site's answer (pure; ADR 0034). `redirected` = the site answered with a 3xx. */
export function classify(site: UsernameSite, status: number, body: string, redirected: boolean): Probe {
  if (redirected) return site.check === 'redirect' ? 'found' : 'unknown';
  switch (site.check) {
    case 'status':
    case 'redirect':
      if (status === 200) return site.check === 'status' ? 'found' : 'unknown';
      return [400, 404, 410].includes(status) ? 'missing' : 'unknown';
    case 'message':
      if (status !== 200 && status !== 404) return 'unknown';
      return body.includes(site.notFound!) ? 'missing' : status === 200 ? 'found' : 'missing';
    case 'exact':
      if (status !== 200) return status === 404 ? 'missing' : 'unknown';
      return body.trim() === site.notFound ? 'missing' : 'found';
  }
}

const registrable = (host: string) => host.split('.').slice(-2).join('.');

/** Username exposure for the user's own handles (PLAN §2.3, ADR 0034). */
export class HandleService {
  private readonly pending = new Set<string>();
  private readonly d: {
    h: HirzDb;
    egress: Egress;
    providers: ProvidersRepo;
    identities: IdentitiesRepo;
    users: UsersRepo;
    jobs: JobQueue;
    decrypt: (user: UserRow, blob: Uint8Array, aad: ReturnType<typeof identityAad>) => Promise<string>;
    accountDomains: (userId: string) => Promise<string[]>;
    kick: () => void;
  };
  constructor(deps: HandleService['d']) {
    this.d = deps;
  }
  private get t() {
    return this.d.h.t;
  }

  async enabled(): Promise<boolean> {
    return (await this.d.providers.get('username_check'))?.enabled ?? false;
  }

  private async handleIdentity(userId: string, identityId: string) {
    const i = await this.d.identities.ownedBy(userId, identityId);
    if (!i || i.type !== 'username') throw new HirzError('not_found');
    return i;
  }

  async report(userId: string, identityId: string): Promise<HandleReport> {
    await this.handleIdentity(userId, identityId);
    const [check] = await this.d.h.db
      .select()
      .from(this.t.handleChecks)
      .where(eq(this.t.handleChecks.identityId, identityId));
    const hits = await this.d.h.db
      .select()
      .from(this.t.handleHits)
      .where(eq(this.t.handleHits.identityId, identityId));
    const owned = new Set((await this.d.accountDomains(userId)).map(registrable));
    return {
      identityId,
      checkedAt: check?.checkedAt ?? null,
      pending: this.pending.has(identityId),
      unknown: check?.unknown ?? 0,
      hits: hits
        .filter((h) => USERNAME_SITES.some((s) => s.key === h.site))
        .map((h) => ({
          site: h.site,
          status: h.status,
          inInventory: owned.has(
            registrable(
              new URL(USERNAME_SITES.find((s) => s.key === h.site)!.probe.replace('{}', 'x')).hostname,
            ),
          ),
          firstSeen: h.firstSeen,
        })),
      enabled: await this.enabled(),
    };
  }

  /** Queue a check: provider on, a username identity of this user, at most once a day. */
  async request(userId: string, identityId: string, now = Date.now()): Promise<void> {
    const i = await this.handleIdentity(userId, identityId);
    if (!(await this.enabled())) throw new HirzError('provider_disabled');
    const [check] = await this.d.h.db
      .select()
      .from(this.t.handleChecks)
      .where(eq(this.t.handleChecks.identityId, i.id));
    if ((check && now - check.checkedAt < HANDLE_CHECK_EVERY_MS) || this.pending.has(i.id))
      throw new HirzError('rate_limited');
    this.pending.add(i.id);
    await this.d.jobs.enqueue(
      JOB_HANDLE_CHECK,
      { identityId: i.id },
      { dedupeKey: `${JOB_HANDLE_CHECK}:${i.id}:${now}` },
    );
    this.d.kick();
  }

  /** Probe every site for one handle and store where it exists. */
  async run(identityId: string, now = Date.now()): Promise<void> {
    try {
      const i = await this.d.identities.byId(identityId);
      if (!i || i.type !== 'username' || !(await this.enabled())) return;
      const user = await this.d.users.byId(i.userId);
      if (!user) return;
      const handle = (await this.d.decrypt(user, i.valueEnc, identityAad(i.id))).trim().replace(/^@/, '');
      const results = new Map<string, Probe>();
      if (HANDLE_RE.test(handle)) {
        const queue = USERNAME_SITES.filter((s) => !s.regex || s.regex.test(handle));
        const worker = async () => {
          for (let s = queue.shift(); s; s = queue.shift()) results.set(s.key, await this.probe(s, handle));
        };
        await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      }
      await this.store(i.id, results, now);
    } finally {
      this.pending.delete(identityId);
    }
  }

  private async probe(site: UsernameSite, handle: string): Promise<Probe> {
    try {
      const res = await this.d.egress.request('username_check', siteUrl(site.probe, handle), {
        timeoutMs: 8_000,
        maxBytes: 2 * 1024 * 1024,
      });
      return classify(site, res.status, res.body.toString('utf8'), false);
    } catch (e) {
      if (e instanceof EgressError && e.code === 'redirect') return classify(site, 0, '', true);
      return 'unknown';
    }
  }

  private async store(identityId: string, results: Map<string, Probe>, now: number): Promise<void> {
    const t = this.t.handleHits;
    const db = this.d.h.db;
    const existing = new Map(
      (await db.select().from(t).where(eq(t.identityId, identityId))).map((h) => [h.site, h]),
    );
    for (const [site, r] of results) {
      const cur = existing.get(site);
      if (r === 'found') {
        if (cur)
          await db
            .update(t)
            .set({ lastSeen: now })
            .where(and(eq(t.identityId, identityId), eq(t.site, site)));
        else await db.insert(t).values({ identityId, site, status: 'found', firstSeen: now, lastSeen: now });
      } else if (r === 'missing' && cur?.status === 'found') {
        // Gone (closed, or renamed): drop it. The user's own "not mine" / "added" answers stay.
        await db.delete(t).where(and(eq(t.identityId, identityId), eq(t.site, site)));
      }
    }
    const unknown = [...results.values()].filter((r) => r === 'unknown').length;
    await db
      .insert(this.t.handleChecks)
      .values({ identityId, checkedAt: now, unknown })
      .onConflictDoUpdate({ target: this.t.handleChecks.identityId, set: { checkedAt: now, unknown } });
  }

  async setStatus(userId: string, identityId: string, site: string, status: HandleHitStatus): Promise<void> {
    await this.handleIdentity(userId, identityId);
    const t = this.t.handleHits;
    const res = await this.d.h.db
      .update(t)
      .set({ status })
      .where(and(eq(t.identityId, identityId), eq(t.site, site)))
      .returning({ site: t.site });
    if (!res.length) throw new HirzError('not_found');
  }

  /** Per handle: sites found, not in the inventory and not answered by the user. */
  async facts(userId: string): Promise<{ identityId: string; label: string | null; count: number }[]> {
    const ids = (await this.d.identities.forUser(userId)).filter((i) => i.type === 'username');
    if (!ids.length) return [];
    const hits = await this.d.h.db
      .select()
      .from(this.t.handleHits)
      .where(
        and(
          inArray(
            this.t.handleHits.identityId,
            ids.map((i) => i.id),
          ),
          eq(this.t.handleHits.status, 'found'),
        ),
      );
    const owned = new Set((await this.d.accountDomains(userId)).map(registrable));
    const hostOf = (site: string) => {
      const s = USERNAME_SITES.find((x) => x.key === site);
      return s ? registrable(new URL(s.probe.replace('{}', 'x')).hostname) : null;
    };
    return ids
      .map((i) => ({
        identityId: i.id,
        label: i.label,
        count: hits.filter((h) => h.identityId === i.id && hostOf(h.site) && !owned.has(hostOf(h.site)!))
          .length,
      }))
      .filter((x) => x.count > 0);
  }

  async export(userId: string) {
    const ids = (await this.d.identities.forUser(userId))
      .filter((i) => i.type === 'username')
      .map((i) => i.id);
    if (!ids.length) return [];
    return this.d.h.db.select().from(this.t.handleHits).where(inArray(this.t.handleHits.identityId, ids));
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_HANDLE_CHECK]: async (job) => {
      const id = (job.payload as { identityId?: unknown }).identityId;
      if (typeof id === 'string') await this.run(id);
    },
  };
}
