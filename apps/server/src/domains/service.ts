import { parse as parseDomain } from 'tldts';
import { newId } from '@hirz/db';
import { HirzError, MAX_DOMAINS, type Domain, type DomainChecks } from '@hirz/shared';
import type { Egress } from '../egress/egress.ts';
import { EgressError } from '../egress/transport.ts';
import type { HouseholdsRepo } from '../repos/households.ts';
import type { DomainRow, DomainsRepo } from '../repos/domains.ts';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import { checkDomain } from './checks.ts';
import { WebChecks } from './web.ts';

/** Owned domains (PLAN §2.7, ADR 0025): CRUD, daily DNS checks, facts for the findings engine. */

export const JOB_DOMAIN_CHECK = 'domain-check';
const DAY = 86_400_000;
/** Alert this many days before a domain or certificate expires (PLAN §2.7). */
export const EXPIRY_THRESHOLDS = [60, 30, 7, 1] as const;

/** The smallest threshold the expiry has crossed, or null (not within 60 days / unknown). */
export function expiryThreshold(expiresAt: number | null, now: number): number | null {
  if (expiresAt === null) return null;
  const days = (expiresAt - now) / DAY;
  let hit: number | null = null;
  for (const t of EXPIRY_THRESHOLDS) if (days <= t) hit = t;
  return hit;
}

export interface DomainServiceDeps {
  repo: DomainsRepo;
  households: HouseholdsRepo;
  egress: Egress;
  providers: ProvidersRepo;
  enqueue: (kind: string, payload: Record<string, unknown>, dedupeKey: string) => Promise<boolean>;
  /** Notify every user who can see the domain (names nothing but the event). */
  notify?: (userIds: string[], event: 'domain_expiry' | 'cert_expiry', key: string) => Promise<void>;
  /** Active lookalikes of owned domains (2.7c), for the findings. */
  lookalikes?: (
    domainIds: string[],
  ) => Promise<{ ownerId: string; id: string; candidate: string; technique: string }[]>;
  /** Drop a removed domain's lookalike hits. */
  dropLookalikes?: (domainId: string) => Promise<void>;
  /** Queue the first lookalike scan (baseline) for a new domain. */
  queueLookalikes?: (domainId: string, now: number) => Promise<void>;
}

/** Per-user facts for the findings engine. */
export interface DomainFacts {
  domains: { id: string; name: string; checks: DomainChecks | null }[];
  lookalikes: { id: string; domainId: string; target: string; candidate: string; technique: string }[];
}

/** The registrable domain (eTLD+1) a name must equal; null when it isn't one. */
export function registrable(name: string): string | null {
  const r = parseDomain(name, { allowPrivateDomains: false });
  if (r.isIp || !r.domain || !r.isIcann) return null;
  return r.domain.toLowerCase();
}

export class DomainService {
  private readonly d: DomainServiceDeps;
  private readonly web: WebChecks;
  constructor(d: DomainServiceDeps) {
    this.d = d;
    this.web = new WebChecks(d.egress);
  }

  async viewers(row: DomainRow): Promise<string[]> {
    if (row.ownerType === 'user') return [row.ownerId];
    return (await this.d.households.members(row.ownerId)).map((m) => m.userId);
  }

  async enabled(): Promise<boolean> {
    return this.d.egress.enabled && !!(await this.d.providers.get('domain_checks'))?.enabled;
  }

  // ---- Access (same model as networks, ADR 0024) ----

  private async access(userId: string, row: DomainRow) {
    if (row.ownerType === 'user') return { view: row.ownerId === userId, manage: row.ownerId === userId };
    const m = await this.d.households.membership(userId);
    const member = !!m && m.householdId === row.ownerId;
    return { view: member, manage: member && m.role === 'admin' };
  }

  async require(userId: string, id: string, manage = false): Promise<DomainRow> {
    const row = await this.d.repo.get(id);
    const a = row ? await this.access(userId, row) : { view: false, manage: false };
    if (!row || !a.view) throw new HirzError('not_found');
    if (manage && !a.manage) throw new HirzError('forbidden');
    return row;
  }

  async visible(userId: string): Promise<DomainRow[]> {
    return this.d.repo.visible(userId, (await this.d.households.membership(userId))?.householdId ?? null);
  }

  async list(userId: string): Promise<{ domains: Domain[]; checksEnabled: boolean }> {
    const rows = await this.visible(userId);
    return {
      checksEnabled: await this.enabled(),
      domains: await Promise.all(
        rows.map(async (r) => ({
          id: r.id,
          ownerType: r.ownerType,
          name: r.name,
          dkimSelectors: r.dkimSelectors,
          subdomains: r.subdomains,
          canManage: (await this.access(userId, r)).manage,
          checks: r.checksJson,
          createdAt: r.createdAt,
        })),
      ),
    };
  }

  // ---- Management ----

  async create(userId: string, name: string, now = Date.now()): Promise<DomainRow> {
    const ascii = name.toLowerCase();
    if (registrable(ascii) !== ascii) throw new HirzError('validation', 'not_registrable');
    const m = await this.d.households.membership(userId);
    // In a household the domain is the household's, so only its admins add one (as with networks).
    if (m && m.role !== 'admin') throw new HirzError('forbidden');
    const visible = await this.visible(userId);
    if (visible.length >= MAX_DOMAINS) throw new HirzError('conflict', 'too_many');
    if (visible.some((d) => d.name === ascii)) throw new HirzError('conflict', 'exists');
    const row: DomainRow = {
      id: newId('dom'),
      ownerType: m ? 'household' : 'user',
      ownerId: m ? m.householdId : userId,
      name: ascii,
      dkimSelectors: [],
      subdomains: [],
      checksJson: null,
      lastCheckedAt: null,
      expiresAt: null,
      certExpiresAt: null,
      lookalikeCheckedAt: null,
      createdAt: now,
    };
    await this.d.repo.insert(row);
    if (await this.enabled()) await this.queue(row.id, now);
    await this.d.queueLookalikes?.(row.id, now);
    return row;
  }

  async update(row: DomainRow, body: { dkimSelectors?: string[]; subdomains?: string[] }): Promise<void> {
    const subs = body.subdomains?.map((s) => s.toLowerCase());
    // Only hosts under this domain: the checks never look up anyone else's names.
    if (subs?.some((s) => !s.endsWith(`.${row.name}`))) throw new HirzError('validation', 'not_subdomain');
    await this.d.repo.update(row.id, {
      ...(body.dkimSelectors ? { dkimSelectors: [...new Set(body.dkimSelectors)] } : {}),
      ...(subs ? { subdomains: [...new Set(subs)] } : {}),
    });
  }

  async remove(row: DomainRow): Promise<void> {
    await this.d.dropLookalikes?.(row.id);
    await this.d.repo.delete(row.id);
  }

  // ---- Checks ----

  private queue(id: string, now: number) {
    return this.d.enqueue(
      JOB_DOMAIN_CHECK,
      { domainId: id },
      `${JOB_DOMAIN_CHECK}:${id}:m${Math.floor(now / 60_000)}`,
    );
  }

  /** Run the checks now (manager button or job). */
  async check(id: string, now = Date.now()): Promise<DomainChecks | null> {
    const row = await this.d.repo.get(id);
    if (!row) return null;
    if (!(await this.enabled())) throw new HirzError('conflict', 'checks_disabled');
    try {
      const lookup = (n: string, t: Parameters<Egress['dns']>[2]) => this.d.egress.dns('domain_checks', n, t);
      const checks = await checkDomain(lookup, row.name, {
        dkimSelectors: row.dkimSelectors,
        subdomains: row.subdomains,
        now,
      });
      if (checks.resolves) {
        // Web hosts: the apex and www, when they have an address.
        const webHosts: string[] = [];
        for (const h of [row.name, `www.${row.name}`]) {
          const [a4, a6] = await Promise.all([lookup(h, 'A'), lookup(h, 'AAAA')]);
          if (a4.status === 'ok' || a6.status === 'ok') webHosts.push(h);
        }
        const rdapOn = this.d.egress.enabled && !!(await this.d.providers.get('rdap'))?.enabled;
        checks.web = await this.web.web(row.name, webHosts, checks.mtaSts, rdapOn, now);
      }
      const certs = (checks.web?.tls ?? []).map((t) => t.validTo).filter((v): v is number => v !== null);
      const expiresAt = checks.web?.rdap?.expiresAt ?? null;
      const certExpiresAt = certs.length ? Math.min(...certs) : null;
      await this.d.repo.update(row.id, { checksJson: checks, lastCheckedAt: now, expiresAt, certExpiresAt });
      await this.alert(row, expiresAt, certExpiresAt, now);
      return checks;
    } catch (e) {
      if (e instanceof EgressError) throw new HirzError('conflict', 'checks_disabled');
      throw e;
    }
  }

  /** One alert per threshold per expiry date (the notify queue dedupes on the key). */
  private async alert(row: DomainRow, expiresAt: number | null, certExpiresAt: number | null, now: number) {
    if (!this.d.notify) return;
    const dom = expiryThreshold(expiresAt, now);
    if (dom !== null)
      await this.d.notify(await this.viewers(row), 'domain_expiry', `${row.id}:dom:${dom}:${expiresAt}`);
    const cert = expiryThreshold(certExpiresAt, now);
    if (cert !== null)
      await this.d.notify(await this.viewers(row), 'cert_expiry', `${row.id}:cert:${cert}:${certExpiresAt}`);
  }

  async facts(userId: string): Promise<DomainFacts> {
    const rows = await this.visible(userId);
    const names = new Map(rows.map((r) => [r.id, r.name]));
    const hits = (await this.d.lookalikes?.(rows.map((r) => r.id))) ?? [];
    return {
      domains: rows.map((r) => ({ id: r.id, name: r.name, checks: r.checksJson })),
      lookalikes: hits.map((h) => ({
        id: h.id,
        domainId: h.ownerId,
        target: names.get(h.ownerId) ?? '',
        candidate: h.candidate,
        technique: h.technique,
      })),
    };
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_DOMAIN_CHECK]: async (job) => {
      const id = (job.payload as { domainId?: unknown }).domainId;
      if (typeof id === 'string' && (await this.enabled())) await this.check(id);
    },
  };

  /** Daily for every domain while the provider is on. */
  readonly schedules: Schedule[] = [
    async (now) => {
      if (!(await this.enabled())) return [];
      return (await this.d.repo.all()).map((r) => ({
        kind: JOB_DOMAIN_CHECK,
        payload: { domainId: r.id },
        dedupeKey: `${JOB_DOMAIN_CHECK}:${r.id}:d${Math.floor(now / DAY)}`,
      }));
    },
  ];
}
