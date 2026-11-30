import { createHash } from 'node:crypto';
import type { AadContext } from '@hirz/crypto';
import { newId } from '@hirz/db';
import type { Egress } from '../egress/egress.ts';
import type { JobQueue, JobRow } from '../jobs/queue.ts';
import { JobError, type JobHandler, type PlannedJob, type Schedule } from '../jobs/worker.ts';
import { identityAad, type IdentitiesRepo } from '../repos/identities.ts';
import { hitDetailsAad, type InfostealerHitRow, type InfostealerRepo } from '../repos/infostealer.ts';
import type { MetaRepo } from '../repos/meta.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import type { UserRow, UsersRepo } from '../repos/users.ts';
import { RateGate, toJobError } from './providers.ts';
import { ParseError } from './parse.ts';
import {
  parseHibpStealerByEmail,
  parseHudsonRock,
  parseSubscribedDomains,
  type StealerRecord,
} from './stealer-parse.ts';

export const JOB_STEALER_CHECK = 'infostealer-check';
export const JOB_HIBP_DOMAINS_SYNC = 'hibp-domains-sync';
export const META_HIBP_DOMAINS = 'hibp.subscribed_domains';
const HIBP = 'https://haveibeenpwned.com/api/v3';
const HUDSON = 'https://cavalier.hudsonrock.com/api/json/v2/osint-tools/search-by-email';
const DAY = 86_400_000;

export type StealerProviderId = 'hibp_stealer' | 'hudson_rock';

/** What a hit stores, encrypted (ADR 0023). */
export interface HitDetails {
  sites?: string[];
  os?: string | null;
  computerName?: string | null;
  services?: { corporate: number | null; user: number | null };
}
/** One hit as the provider reports it, before it is stored. */
export interface ProviderHit {
  key: string;
  observedAt: number | null;
  details: HitDetails;
}

/** Infostealer lookups (ADR 0023). Throw JobError on failure. */
export interface StealerProvider {
  readonly id: StealerProviderId;
  hitsFor(email: string): Promise<ProviderHit[]>;
}

function httpError(status: number, headers: Record<string, string>): JobError {
  if (status === 429) {
    const s = Number(headers['retry-after']);
    return new JobError('rate_limited', {
      retryAt: Date.now() + (Number.isFinite(s) && s > 0 ? s * 1000 : 60_000),
    });
  }
  if (status === 401 || status === 403) return new JobError('auth', { permanent: true });
  return new JobError(`http_${status}`);
}

export class HibpStealerProvider implements StealerProvider {
  readonly id = 'hibp_stealer' as const;
  private readonly egress: Egress;
  private readonly gate: RateGate;
  constructor(egress: Egress, gate = new RateGate(6_000)) {
    this.egress = egress;
    this.gate = gate;
  }
  async hitsFor(email: string): Promise<ProviderHit[]> {
    try {
      const key = await this.egress.apiKey('hibp_stealer');
      if (!key) throw new JobError('provider_key_required', { permanent: true });
      await this.gate.wait();
      const res = await this.egress.json(
        'hibp_stealer',
        `${HIBP}/stealerlogsbyemail/${encodeURIComponent(email)}`,
        {
          headers: { 'hibp-api-key': key },
        },
      );
      if (res.status === 404) return [];
      if (res.status !== 200) throw httpError(res.status, res.headers);
      const sites = parseHibpStealerByEmail(res.data);
      return sites.length ? [{ key: 'hibp', observedAt: null, details: { sites } }] : [];
    } catch (e) {
      throw toJobError(e);
    }
  }
}

export class HudsonRockProvider implements StealerProvider {
  readonly id = 'hudson_rock' as const;
  private readonly egress: Egress;
  private readonly gate: RateGate;
  constructor(egress: Egress, gate = new RateGate(2_000)) {
    this.egress = egress;
    this.gate = gate;
  }
  async hitsFor(email: string): Promise<ProviderHit[]> {
    try {
      await this.gate.wait();
      const res = await this.egress.json('hudson_rock', `${HUDSON}?email=${encodeURIComponent(email)}`);
      if (res.status !== 200) throw httpError(res.status, res.headers);
      if (res.data === undefined) throw new ParseError('hudson rock');
      return parseHudsonRock(res.data).map((r: StealerRecord) => ({
        key: r.key,
        observedAt: r.observedAt,
        details: { os: r.os, computerName: r.computerName, services: r.services },
      }));
    } catch (e) {
      throw toJobError(e);
    }
  }
}

export interface InfostealerServiceDeps {
  repo: InfostealerRepo;
  identities: IdentitiesRepo;
  users: UsersRepo;
  providers: ProvidersRepo;
  meta: MetaRepo;
  queue: JobQueue;
  egress: Egress;
  encryptFor(user: Pick<UserRow, 'id' | 'dekWrapped'>, value: string, aad: AadContext): Promise<Buffer>;
  decryptFor(user: Pick<UserRow, 'id' | 'dekWrapped'>, blob: Uint8Array, aad: AadContext): Promise<string>;
  onNewHits?: (userId: string, hitIds: string[]) => Promise<void>;
  /** Overrides for tests. */
  checkers?: Partial<Record<StealerProviderId, StealerProvider>>;
  rateGateMs?: number;
}

const weekKey = (ms: number) => `w${Math.floor(ms / (7 * DAY))}`;
const emailDomain = (email: string) => email.slice(email.lastIndexOf('@') + 1).toLowerCase();
const sameDetails = (a: string, b: HitDetails) => a === JSON.stringify(b);

/** Infostealer exposure checks (PLAN §2.2, ADR 0023). */
export class InfostealerService {
  private readonly d: InfostealerServiceDeps;
  private readonly checkers: Record<StealerProviderId, StealerProvider>;
  constructor(deps: InfostealerServiceDeps) {
    this.d = deps;
    const gate = () => new RateGate(deps.rateGateMs ?? 6_000);
    this.checkers = {
      hibp_stealer: deps.checkers?.hibp_stealer ?? new HibpStealerProvider(deps.egress, gate()),
      hudson_rock: deps.checkers?.hudson_rock ?? new HudsonRockProvider(deps.egress, gate()),
    };
  }

  private async enabled(id: string): Promise<boolean> {
    return this.d.egress.enabled && !!(await this.d.providers.get(id))?.enabled;
  }

  /** Domains verified on the HIBP account (cached, refreshed daily). */
  async subscribedDomains(): Promise<string[]> {
    const raw = await this.d.meta.get(META_HIBP_DOMAINS);
    try {
      const v: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  async syncSubscribedDomains(): Promise<string[]> {
    try {
      const key = await this.d.egress.apiKey('hibp_domains');
      if (!key) throw new JobError('provider_key_required', { permanent: true });
      // Either HIBP feature may ask; egress records the call under the one that's on.
      const provider = (await this.enabled('hibp_domains')) ? 'hibp_domains' : 'hibp_stealer';
      const res = await this.d.egress.json(provider, `${HIBP}/subscribeddomains`, {
        headers: { 'hibp-api-key': key },
      });
      if (res.status !== 200) throw httpError(res.status, res.headers);
      const domains = parseSubscribedDomains(res.data);
      await this.d.meta.set(META_HIBP_DOMAINS, JSON.stringify(domains));
      return domains;
    } catch (e) {
      throw toJobError(e);
    }
  }

  /** HIBP for addresses on verified domains, else Hudson Rock, else none (ADR 0023). */
  async providerFor(email: string): Promise<StealerProviderId | null> {
    if ((await this.enabled('hibp_stealer')) && (await this.subscribedDomains()).includes(emailDomain(email)))
      return 'hibp_stealer';
    if (await this.enabled('hudson_rock')) return 'hudson_rock';
    return null;
  }

  async anyEnabled(): Promise<boolean> {
    return (await this.enabled('hibp_stealer')) || (await this.enabled('hudson_rock'));
  }

  /** Check one identity. Returns the ids of hits that are new or changed. Plaintext lives only here. */
  async checkIdentity(identityId: string, now = Date.now()): Promise<string[]> {
    const identity = await this.d.identities.byId(identityId);
    if (!identity || identity.type !== 'email' || !identity.monitor) return [];
    const user = await this.d.users.byId(identity.userId);
    if (!user) return [];
    const email = await this.d.decryptFor(user, identity.valueEnc, identityAad(identity.id));
    const providerId = await this.providerFor(email);
    if (!providerId) {
      await this.d.identities.update(identity.id, { stealerCheckError: 'no_provider' });
      return [];
    }
    let hits: ProviderHit[];
    try {
      hits = await this.checkers[providerId].hitsFor(email);
    } catch (e) {
      await this.d.identities.update(identity.id, {
        stealerCheckError: e instanceof JobError ? e.code : 'internal',
        stealerCheckProvider: providerId,
      });
      throw e;
    }
    const existing = new Map(
      (await this.d.repo.forIdentity(identity.id))
        .filter((r) => r.provider === providerId)
        .map((r) => [r.providerKey, r]),
    );
    const changed: string[] = [];
    for (const h of hits) {
      const row = existing.get(h.key);
      if (!row) {
        const id = newId('ish');
        await this.d.repo.insert({
          id,
          userId: user.id,
          identityId: identity.id,
          provider: providerId,
          providerKey: h.key,
          observedAt: h.observedAt,
          detailsEnc: await this.d.encryptFor(user, JSON.stringify(h.details), hitDetailsAad(id)),
          status: 'open',
          history: [{ status: 'open', at: now }],
          firstSeen: now,
          lastSeen: now,
          changedAt: now,
          resolvedAt: null,
        });
        changed.push(id);
        continue;
      }
      const cur = await this.d.decryptFor(user, row.detailsEnc, hitDetailsAad(row.id));
      if (sameDetails(cur, h.details)) {
        await this.d.repo.update(row.id, { lastSeen: now });
        continue;
      }
      // New details (e.g. more sites): update, and reopen if the user had resolved it.
      await this.d.repo.update(row.id, {
        detailsEnc: await this.d.encryptFor(user, JSON.stringify(h.details), hitDetailsAad(row.id)),
        observedAt: h.observedAt,
        lastSeen: now,
        changedAt: now,
        ...(row.status === 'resolved'
          ? {
              status: 'open' as const,
              resolvedAt: null,
              history: [...row.history, { status: 'open', at: now }],
            }
          : {}),
      });
      changed.push(row.id);
    }
    await this.d.identities.update(identity.id, {
      stealerCheckedAt: now,
      stealerCheckProvider: providerId,
      stealerCheckError: null,
    });
    if (changed.length) await this.d.onNewHits?.(user.id, changed);
    return changed;
  }

  async readDetails(user: Pick<UserRow, 'id' | 'dekWrapped'>, row: InfostealerHitRow): Promise<HitDetails> {
    try {
      const v: unknown = JSON.parse(await this.d.decryptFor(user, row.detailsEnc, hitDetailsAad(row.id)));
      return v && typeof v === 'object' ? (v as HitDetails) : {};
    } catch {
      return {};
    }
  }

  async requestCheck(identityId: string, now = Date.now()): Promise<boolean> {
    if (!(await this.anyEnabled())) return false;
    return !!(await this.d.queue.enqueue(
      JOB_STEALER_CHECK,
      { identityId },
      { dedupeKey: `${JOB_STEALER_CHECK}:${identityId}:m${Math.floor(now / 60_000)}` },
    ));
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_STEALER_CHECK]: async (job: JobRow) => {
      const id = job.payload.identityId;
      if (typeof id !== 'string') throw new JobError('bad_payload', { permanent: true });
      await this.checkIdentity(id);
    },
    [JOB_HIBP_DOMAINS_SYNC]: async () => {
      if ((await this.enabled('hibp_stealer')) || (await this.enabled('hibp_domains')))
        await this.syncSubscribedDomains();
    },
  };

  readonly schedules: Schedule[] = [
    // Verified-domain list: daily, early.
    async (now) => {
      if (!((await this.enabled('hibp_stealer')) || (await this.enabled('hibp_domains')))) return [];
      return [
        {
          kind: JOB_HIBP_DOMAINS_SYNC,
          payload: {},
          dedupeKey: `${JOB_HIBP_DOMAINS_SYNC}:${new Date(now).toISOString().slice(0, 10)}`,
        },
      ];
    },
    // One check per monitored identity per week, spread over the week by a stable offset.
    async (now) => {
      if (!(await this.anyEnabled())) return [];
      const week = Math.floor(now / (7 * DAY)) * 7 * DAY;
      return (await this.d.identities.monitoredIds()).map((id): PlannedJob => ({
        kind: JOB_STEALER_CHECK,
        payload: { identityId: id },
        dedupeKey: `${JOB_STEALER_CHECK}:${id}:${weekKey(now)}`,
        runAt: week + (createHash('sha256').update(`stealer:${id}`).digest().readUInt32BE(0) % (7 * DAY)),
      }));
    },
  ];
}
