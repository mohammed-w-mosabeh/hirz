import { createHash } from 'node:crypto';
import type { AadContext } from '@hirz/crypto';
import type { Egress } from '../egress/egress.ts';
import type { JobQueue, JobRow } from '../jobs/queue.ts';
import { JobError, type JobHandler, type PlannedJob, type Schedule } from '../jobs/worker.ts';
import type { BreachesRepo } from '../repos/breaches.ts';
import { identityAad, type IdentitiesRepo } from '../repos/identities.ts';
import type { MetaRepo } from '../repos/meta.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import type { UserRow, UsersRepo } from '../repos/users.ts';
import type { PluginRegistry } from '../provider-plugins/registry.ts';
import { PluginBreachProvider } from '../provider-plugins/breach.ts';
import {
  matchServiceBreaches,
  type AccountDomain,
  type NewBreach,
  type ServiceBreachMatch,
} from './match.ts';
import {
  HibpAccountProvider,
  HibpCatalogProvider,
  RateGate,
  XposedOrNotProvider,
  type AccountBreachProvider,
  type BuiltinCheckProviderId,
  type CatalogProvider,
  type CheckProviderId,
} from './providers.ts';

export const JOB_CATALOG_SYNC = 'breach-catalog-sync';
export const JOB_BREACH_CHECK = 'breach-check';
export const META_CATALOG_SYNCED = 'breaches.catalog_synced_at';
const DAY = 86_400_000;

/** Where account domains come from. Step 1.4 (account inventory) provides the real source. */
export interface AccountDomainSource {
  all(): Promise<AccountDomain[]>;
}
export const noAccounts: AccountDomainSource = { all: async () => [] };

export interface BreachServiceDeps {
  identities: IdentitiesRepo;
  breaches: BreachesRepo;
  users: UsersRepo;
  providers: ProvidersRepo;
  meta: MetaRepo;
  queue: JobQueue;
  egress: Egress;
  decryptFor(user: Pick<UserRow, 'id' | 'dekWrapped'>, blob: Uint8Array, aad: AadContext): Promise<string>;
  accounts?: AccountDomainSource;
  /** Called with service-breached matches after a catalog sync (notifications in step 1.7). */
  onServiceBreached?: (matches: ServiceBreachMatch[], added: NewBreach[]) => Promise<void>;
  /** Called with new identity-breach link ids after a check. */
  onNewBreaches?: (identityId: string, linkIds: string[]) => Promise<void>;
  /** Provider plugins (ADR 0044); breach_account ones become check providers. */
  plugins?: PluginRegistry;
  /** Overrides for tests. */
  checkProviders?: Partial<Record<CheckProviderId, AccountBreachProvider>>;
  catalog?: CatalogProvider;
  /** Spacing between provider calls (tests use 0). */
  rateGateMs?: { hibp?: number; xposedornot?: number };
}

/** Stable per-identity offset inside the day so daily checks spread out without random state. */
export const dayOffset = (id: string): number =>
  createHash('sha256').update(id).digest().readUInt32BE(0) % DAY;
const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Identity breach checks and catalog sync (ADR 0011). */
export class BreachService {
  private readonly d: BreachServiceDeps;
  private readonly checkers: Record<BuiltinCheckProviderId, AccountBreachProvider> &
    Partial<Record<CheckProviderId, AccountBreachProvider>>;
  /** Plugin check providers, in registry (id) order. */
  private readonly pluginIds: CheckProviderId[] = [];
  private readonly catalog: CatalogProvider;

  constructor(deps: BreachServiceDeps) {
    this.d = deps;
    this.checkers = {
      hibp_account:
        deps.checkProviders?.hibp_account ??
        new HibpAccountProvider(deps.egress, new RateGate(deps.rateGateMs?.hibp ?? 6_000)),
      xposedornot:
        deps.checkProviders?.xposedornot ??
        new XposedOrNotProvider(deps.egress, new RateGate(deps.rateGateMs?.xposedornot ?? 1_000)),
    };
    for (const p of deps.plugins?.list() ?? []) {
      if (p.manifest.kind !== 'breach_account') continue;
      this.checkers[p.id] =
        deps.checkProviders?.[p.id] ?? new PluginBreachProvider(p.id, p.manifest, deps.egress);
      this.pluginIds.push(p.id);
    }
    this.catalog = deps.catalog ?? new HibpCatalogProvider(deps.egress);
  }

  /**
   * HIBP when enabled with a key, else XposedOrNot when enabled, else the first enabled breach plugin
   * (by id, with its key if it needs one; ADR 0044), else none.
   */
  async checkProvider(): Promise<CheckProviderId | null> {
    if (!this.d.egress.enabled) return null;
    const s = await this.d.providers.all();
    const hibp = s.get('hibp_account');
    if (hibp?.enabled && hibp.apiKeyEnc) return 'hibp_account';
    if (s.get('xposedornot')?.enabled) return 'xposedornot';
    for (const id of this.pluginIds) {
      const row = s.get(id);
      const needsKey = this.d.plugins?.get(id)?.manifest.apiKey === 'required';
      if (row?.enabled && (!needsKey || row.apiKeyEnc)) return id;
    }
    return null;
  }

  async catalogEnabled(): Promise<boolean> {
    return this.d.egress.enabled && !!(await this.d.providers.get('hibp_catalog'))?.enabled;
  }

  async syncCatalog(
    now = Date.now(),
  ): Promise<{ total: number; added: NewBreach[]; matches: ServiceBreachMatch[] }> {
    const items = await this.catalog.fetchCatalog();
    const baseline = (await this.d.meta.get(META_CATALOG_SYNCED)) === undefined;
    const added = await this.d.breaches.upsertCatalog(items, now);
    await this.d.meta.set(META_CATALOG_SYNCED, String(now));
    // The first sync is a baseline: old breaches aren't news (ADR 0011).
    const fresh = baseline ? [] : added;
    const matches = fresh.length
      ? matchServiceBreaches(fresh, await (this.d.accounts ?? noAccounts).all())
      : [];
    if (matches.length) await this.d.onServiceBreached?.(matches, fresh);
    return { total: items.length, added: fresh, matches };
  }

  /** Check one identity. Returns the new link ids. The plaintext value lives only inside this call. */
  async checkIdentity(identityId: string, now = Date.now()): Promise<string[]> {
    const identity = await this.d.identities.byId(identityId);
    if (!identity || identity.type !== 'email') return [];
    const providerId = await this.checkProvider();
    if (!providerId) {
      await this.d.identities.update(identity.id, { lastCheckError: 'no_provider' });
      return [];
    }
    const user = await this.d.users.byId(identity.userId);
    if (!user) return [];
    const email = await this.d.decryptFor(user, identity.valueEnc, identityAad(identity.id));
    let names: string[];
    try {
      const checker = this.checkers[providerId];
      if (!checker) throw new JobError('provider_unknown', { permanent: true });
      names = await checker.breachesFor(email);
    } catch (e) {
      const code = e instanceof JobError ? e.code : 'internal';
      await this.d.identities.update(identity.id, { lastCheckError: code, lastCheckProvider: providerId });
      throw e;
    }
    const ids = await this.d.breaches.resolveNames(
      names,
      // Names a provider reports that the HIBP catalog lacks become stubs under that provider.
      providerId === 'hibp_account' ? 'hibp' : providerId,
      now,
    );
    const added = await this.d.identities.linkBreaches(identity.id, ids, providerId, now);
    await this.d.identities.update(identity.id, {
      lastCheckedAt: now,
      lastCheckProvider: providerId,
      lastCheckError: null,
    });
    if (added.length) await this.d.onNewBreaches?.(identity.id, added);
    return added;
  }

  /** Queue a check now (user pressed "check", or a new identity). At most one per identity per minute. */
  async requestCheck(identityId: string, now = Date.now()): Promise<boolean> {
    const bucket = Math.floor(now / 60_000);
    return !!(await this.d.queue.enqueue(
      JOB_BREACH_CHECK,
      { identityId },
      { dedupeKey: `${JOB_BREACH_CHECK}:${identityId}:m${bucket}` },
    ));
  }

  async requestCatalogSync(now = Date.now()): Promise<boolean> {
    return !!(await this.d.queue.enqueue(
      JOB_CATALOG_SYNC,
      {},
      {
        dedupeKey: `${JOB_CATALOG_SYNC}:m${Math.floor(now / 60_000)}`,
      },
    ));
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_CATALOG_SYNC]: async () => {
      if (!(await this.catalogEnabled())) return;
      await this.syncCatalog();
    },
    [JOB_BREACH_CHECK]: async (job: JobRow) => {
      const id = job.payload.identityId;
      if (typeof id !== 'string') throw new JobError('bad_payload', { permanent: true });
      await this.checkIdentity(id);
    },
  };

  /** Daily catalog sync (shortly after midnight UTC) and one daily check per monitored identity. */
  readonly schedules: Schedule[] = [
    async (now) => {
      if (!(await this.catalogEnabled())) return [];
      return [{ kind: JOB_CATALOG_SYNC, payload: {}, dedupeKey: `${JOB_CATALOG_SYNC}:${dayKey(now)}` }];
    },
    async (now) => {
      if (!(await this.checkProvider())) return [];
      const start = Math.floor(now / DAY) * DAY;
      return (await this.d.identities.monitoredIds()).map((id): PlannedJob => ({
        kind: JOB_BREACH_CHECK,
        payload: { identityId: id },
        dedupeKey: `${JOB_BREACH_CHECK}:${id}:${dayKey(now)}`,
        runAt: start + dayOffset(id),
      }));
    },
  ];
}
