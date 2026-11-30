import type { Egress } from '../egress/egress.ts';
import type { JobQueue, JobRow } from '../jobs/queue.ts';
import { JobError, type JobHandler, type PlannedJob, type Schedule } from '../jobs/worker.ts';
import type { DomainData, HibpDomainsRepo } from '../repos/hibp-domains.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import type { InfostealerService } from './infostealer.ts';
import { toJobError } from './providers.ts';
import { parseHibpDomainBreaches, parseHibpDomainStealer } from './stealer-parse.ts';

export const JOB_DOMAIN_CHECK = 'hibp-domain-check';
const HIBP = 'https://haveibeenpwned.com/api/v3';
const DAY = 86_400_000;

export interface DomainSearchDeps {
  repo: HibpDomainsRepo;
  providers: ProvidersRepo;
  queue: JobQueue;
  egress: Egress;
  infostealer: InfostealerService;
  /** New alias→breach / alias→site pairs since the last check (counts only reach admins). */
  onNew?: (domain: string, pairs: number) => Promise<void>;
}

/** Pairs in `next` that weren't in `prev`. */
export function newPairs(
  prev: Record<string, string[]> | undefined,
  next: Record<string, string[]> | undefined,
): number {
  let n = 0;
  for (const [alias, vals] of Object.entries(next ?? {})) {
    const old = new Set(prev?.[alias] ?? []);
    for (const v of vals) if (!old.has(v)) n++;
  }
  return n;
}

/** HIBP domain search for the operator's verified domains (PLAN §2.2, ADR 0023). Admin only. */
export class DomainSearchService {
  private readonly d: DomainSearchDeps;
  constructor(deps: DomainSearchDeps) {
    this.d = deps;
  }

  async enabled(): Promise<boolean> {
    return this.d.egress.enabled && !!(await this.d.providers.get('hibp_domains'))?.enabled;
  }

  private async get(path: string, provider: 'hibp_domains' | 'hibp_stealer', key: string) {
    const res = await this.d.egress.json(provider, `${HIBP}${path}`, { headers: { 'hibp-api-key': key } });
    if (res.status === 404) return {};
    if (res.status === 429) {
      const s = Number(res.headers['retry-after']);
      throw new JobError('rate_limited', {
        retryAt: Date.now() + (Number.isFinite(s) && s > 0 ? s * 1000 : 60_000),
      });
    }
    if (res.status === 401 || res.status === 403) throw new JobError('auth', { permanent: true });
    if (res.status !== 200) throw new JobError(`http_${res.status}`);
    return res.data;
  }

  async checkDomain(domain: string, now = Date.now()): Promise<number> {
    if (!(await this.d.infostealer.subscribedDomains()).includes(domain)) return 0;
    try {
      const key = await this.d.egress.apiKey('hibp_domains');
      if (!key) throw new JobError('provider_key_required', { permanent: true });
      const data: DomainData = {
        breaches: parseHibpDomainBreaches(
          await this.get(`/breacheddomain/${encodeURIComponent(domain)}`, 'hibp_domains', key),
        ),
      };
      if (this.d.egress.enabled && (await this.d.providers.get('hibp_stealer'))?.enabled)
        data.stealer = parseHibpDomainStealer(
          await this.get(`/stealerlogsbyemaildomain/${encodeURIComponent(domain)}`, 'hibp_stealer', key),
        );
      const row = await this.d.repo.get(domain);
      const prev = row ? await this.d.repo.read(row) : null;
      await this.d.repo.save(domain, data, now);
      // The first check is a baseline, like the breach catalog (ADR 0011).
      const fresh = prev ? newPairs(prev.breaches, data.breaches) + newPairs(prev.stealer, data.stealer) : 0;
      if (fresh > 0) await this.d.onNew?.(domain, fresh);
      return fresh;
    } catch (e) {
      const je = toJobError(e);
      await this.d.repo.setError(domain, je.code, now);
      throw je;
    }
  }

  /** Refresh the verified list, drop results of domains that left it, queue a check of each. */
  async syncAndQueue(now = Date.now()): Promise<string[]> {
    const domains = await this.d.infostealer.syncSubscribedDomains();
    await this.d.repo.deleteExcept(domains);
    for (const domain of domains)
      await this.d.queue.enqueue(
        JOB_DOMAIN_CHECK,
        { domain },
        { dedupeKey: `${JOB_DOMAIN_CHECK}:${domain}:m${Math.floor(now / 60_000)}` },
      );
    return domains;
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_DOMAIN_CHECK]: async (job: JobRow) => {
      const domain = job.payload.domain;
      if (typeof domain !== 'string') throw new JobError('bad_payload', { permanent: true });
      if (!(await this.enabled())) return;
      await this.checkDomain(domain);
    },
  };

  /** Weekly check per verified domain. */
  readonly schedules: Schedule[] = [
    async (now) => {
      if (!(await this.enabled())) return [];
      const week = `w${Math.floor(now / (7 * DAY))}`;
      return (await this.d.infostealer.subscribedDomains()).map((domain): PlannedJob => ({
        kind: JOB_DOMAIN_CHECK,
        payload: { domain },
        dedupeKey: `${JOB_DOMAIN_CHECK}:${domain}:${week}`,
      }));
    },
  ];
}
