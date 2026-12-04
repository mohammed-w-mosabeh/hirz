import { randomInt } from 'node:crypto';
import {
  decrypt,
  deriveServerKeys,
  encrypt,
  fromBase64Url,
  makeKeyCheck,
  toBase64Url,
  unwrapKey,
  verifyKeyCheck,
  blindIndex,
  type AadContext,
  type ServerKeys,
} from '@hirz/crypto';
import { AuditLog, migrateDatabase, openDatabase, type HirzDb, type MigrateResult } from '@hirz/db';
import { and, eq, isNotNull } from 'drizzle-orm';
import { HirzError, type HirzConfig } from '@hirz/shared';
import { resolveMasterKey, type MasterKey } from './keys.ts';
import { AccountService } from './accounts/service.ts';
import { DatasetSync } from './accounts/dataset-sync.ts';
import { loadTierTable } from './accounts/tiers.ts';
import { BreachService } from './breaches/service.ts';
import { FindingsService } from './findings/service.ts';
import { HouseholdService } from './households/service.ts';
import { HouseholdsRepo } from './repos/households.ts';
import { CliDevicesRepo } from './repos/cli-devices.ts';
import { loadChecklist, type CatalogItem } from './checklist/catalog.ts';
import { ChecklistRepo } from './repos/checklist.ts';
import { NotificationsRepo } from './repos/notifications.ts';
import { BackupService } from './backup/service.ts';
import { ensureDemo, seedDemo } from './demo/seed.ts';
import { NotifyService, smtpMailer, type Mailer } from './notify/service.ts';
import { WeekService } from './findings/week.ts';
import { loadPlaybooks, type Playbook } from './breaches/playbooks.ts';
import { Egress } from './egress/egress.ts';
import { JobQueue } from './jobs/queue.ts';
import { Worker } from './jobs/worker.ts';
import type { Transport } from './egress/transport.ts';
import { AccountsRepo } from './repos/accounts.ts';
import { SecurityKeysRepo } from './repos/security-keys.ts';
import { DrillsRepo } from './repos/drills.ts';
import { InfostealerRepo } from './repos/infostealer.ts';
import { InfostealerService } from './breaches/infostealer.ts';
import { DomainSearchService } from './breaches/domains.ts';
import { HibpDomainsRepo } from './repos/hibp-domains.ts';
import { NetworkRepo } from './repos/network.ts';
import { DomainsRepo } from './repos/domains.ts';
import { DomainService } from './domains/service.ts';
import { DeviceService } from './devices/service.ts';
import type { DockerTransport } from './egress/docker.ts';
import { ServicesService } from './selfhosted/service.ts';
import { ConnectedAppsService } from './connected/service.ts';
import { BrokerService } from './brokers/service.ts';
import { HandleService } from './handles/service.ts';
import { loadPrograms, ProgramService } from './programs/service.ts';
import { programChecks } from './programs/checks.ts';
import { AchievementService } from './achievements/service.ts';
import { OidcService } from './oidc/service.ts';
import { LegacyService } from './legacy/service.ts';
import { ApiTokenService } from './tokens/service.ts';
import { listSecurityKeys } from './accounts/keys.ts';
import { identityAad } from './repos/identities.ts';
import { oidcFetch, type OidcSend } from './egress/oidc.ts';
import { loadCurated } from './brokers/registry.ts';
import { EndpointsRepo } from './repos/endpoints.ts';
import { blastFor } from './accounts/blast-service.ts';
import { JOB_LOOKALIKE_SCAN, LookalikeService } from './domains/lookalikes.ts';
import type { DnsBackend } from './egress/dns.ts';
import type { TlsProbe } from './egress/tls-probe.ts';
import { NetworkService } from './network/service.ts';
import { loadNetLists } from './network/lists.ts';
import { OuiService } from './network/oui.ts';
import { DigestService } from './notify/digest.ts';
import { DrillService } from './drills/service.ts';
import { BreachesRepo } from './repos/breaches.ts';
import { FindingsRepo } from './repos/findings.ts';
import { ChallengesRepo } from './repos/challenges.ts';
import { CredentialsRepo } from './repos/credentials.ts';
import { IdentitiesRepo } from './repos/identities.ts';
import { META, MetaRepo } from './repos/meta.ts';
import { ProvidersRepo } from './repos/providers.ts';
import { PluginRegistry } from './provider-plugins/registry.ts';
import { MspService } from './msp/service.ts';
import { loadVapid, type Vapid } from './notify/webpush.ts';
import { SessionsRepo } from './repos/sessions.ts';
import { UsersRepo, type UserRow } from './repos/users.ts';
import { VaultRepo } from './repos/vault.ts';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface AppContext {
  config: HirzConfig;
  h: HirzDb;
  masterKey: MasterKey;
  keys: ServerKeys;
  audit: AuditLog;
  meta: MetaRepo;
  users: UsersRepo;
  sessions: SessionsRepo;
  challenges: ChallengesRepo;
  credentials: CredentialsRepo;
  providers: ProvidersRepo;
  /** Provider plugins loaded at startup (ADR 0044). */
  plugins: PluginRegistry;
  egress: Egress;
  identities: IdentitiesRepo;
  vault: VaultRepo;
  breaches: BreachesRepo;
  accounts: AccountsRepo;
  securityKeys: SecurityKeysRepo;
  drills: DrillsRepo;
  infostealerHits: InfostealerRepo;
  infostealer: InfostealerService;
  hibpDomains: HibpDomainsRepo;
  domainSearch: DomainSearchService;
  network: NetworkRepo;
  networkService: NetworkService;
  domains: DomainService;
  devices: DeviceService;
  services: ServicesService;
  connectedApps: ConnectedAppsService;
  brokers: BrokerService;
  handles: HandleService;
  programs: ProgramService;
  achievements: AchievementService;
  oidc: OidcService;
  legacy: LegacyService;
  apiTokens: ApiTokenService;
  lookalikes: LookalikeService;
  oui: OuiService;
  drillService: DrillService;
  accountService: AccountService;
  datasetSync: DatasetSync;
  findings: FindingsRepo;
  checklist: ChecklistRepo;
  notifications: NotificationsRepo;
  notify: NotifyService;
  digest: DigestService;
  backups: BackupService;
  checklistCatalog: readonly CatalogItem[];
  findingsService: FindingsService;
  households: HouseholdsRepo;
  cliDevices: CliDevicesRepo;
  householdService: HouseholdService;
  /** Pro / MSP mode (ADR 0046). */
  msp: MspService;
  weekService: WeekService;
  jobs: JobQueue;
  /** Created stopped; main.ts starts it. Tests call `worker.runDue()`. */
  worker: Worker;
  breachService: BreachService;
  playbooks: Playbook[];
  migration: MigrateResult;
  /** One-time first-run code (ADR 0007); undefined once setup is complete. */
  setupCode: string | undefined;
  ipHash(ip: string): Promise<string>;
  userDek(user: Pick<UserRow, 'id' | 'dekWrapped'>): Promise<Uint8Array>;
  encryptFor(user: Pick<UserRow, 'id' | 'dekWrapped'>, value: string, aad: AadContext): Promise<Buffer>;
  decryptFor(user: Pick<UserRow, 'id' | 'dekWrapped'>, blob: Uint8Array, aad: AadContext): Promise<string>;
  isSetupComplete(): Promise<boolean>;
  close(): Promise<void>;
}

export function generateSetupCode(): string {
  return Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

export class MasterKeyMismatchError extends Error {
  constructor() {
    super(
      'The master key does not match this database. Restore the correct HIRZ_MASTER_KEY / master.key ' +
        '(data encrypted under another key cannot be read).',
    );
    this.name = 'MasterKeyMismatchError';
  }
}

export interface ContextOptions {
  /** Outbound transport override (tests). */
  transport?: Transport;
  /** Provider call spacing override (tests). */
  rateGateMs?: { hibp?: number; xposedornot?: number };
  /** Email transport override (tests); otherwise built from HIRZ_SMTP_*. */
  mailer?: Mailer;
  /** age scrypt work factor for passphrase backups (tests use a low value). */
  scryptLogN?: number;
  /** TCP probe for the server-side outside check (tests: never touch the internet). */
  outsideProbe?: (ip: string, ports: readonly number[]) => Promise<number[]>;
  /** DNS backend for the domain checks (tests: synthetic zone data). */
  dns?: DnsBackend;
  /** TLS probe for the domain checks (tests). */
  tlsProbe?: TlsProbe;
  /** Docker proxy transport for the services check (tests). */
  docker?: DockerTransport;
  /** OIDC provider transport (tests: a fake identity provider). */
  oidcSend?: OidcSend;
  /** Provider plugins (tests); otherwise loaded from HIRZ_PLUGIN_DIR. */
  plugins?: PluginRegistry;
}

export async function createContext(config: HirzConfig, opts: ContextOptions = {}): Promise<AppContext> {
  const h = openDatabase(config.db);
  try {
    const migration = await migrateDatabase(h);
    const meta = new MetaRepo(h);
    const masterKey = await resolveMasterKey(config);
    const keys = await deriveServerKeys(masterKey.key);

    const kcv = await meta.get(META.kekCheck);
    if (kcv === undefined) {
      await meta.set(META.kekCheck, toBase64Url(await makeKeyCheck(keys.kek)));
      await meta.set(META.keyGenerated, String(masterKey.source === 'data-dir'));
    } else if (!(await verifyKeyCheck(keys.kek, fromBase64Url(kcv)))) {
      throw new MasterKeyMismatchError();
    }

    const users = new UsersRepo(h);
    const credentials = new CredentialsRepo(h);
    const providers = new ProvidersRepo(h, keys.settings);
    const plugins = opts.plugins ?? (await PluginRegistry.load(config.pluginDir));
    const egress = new Egress({
      providers,
      plugins,
      enabled: !config.demoMode,
      transport: opts.transport,
      tcpProbe: opts.outsideProbe,
      dns: opts.dns,
      tlsProbe: opts.tlsProbe,
      dockerProxyUrl: config.dockerProxyUrl,
      docker: opts.docker,
    });
    const identities = new IdentitiesRepo(h);
    const breaches = new BreachesRepo(h);
    const jobs = new JobQueue(h);
    const accounts = new AccountsRepo(h);
    const securityKeys = new SecurityKeysRepo(h);
    const vault = new VaultRepo(h);
    const playbooks = loadPlaybooks();
    const tiers = loadTierTable();
    let setupCompleteCache = (await meta.get(META.setupComplete)) === 'true';

    let vapid: Promise<Vapid> | undefined;
    const ctx: AppContext = {
      config,
      h,
      masterKey,
      keys,
      audit: new AuditLog(h),
      meta,
      users,
      sessions: new SessionsRepo(h, {
        idleSeconds: config.sessionIdleSeconds,
        absoluteSeconds: config.sessionAbsoluteSeconds,
      }),
      challenges: new ChallengesRepo(h),
      credentials,
      providers,
      plugins,
      egress,
      identities,
      vault,
      breaches,
      accounts,
      securityKeys,
      drills: new DrillsRepo(h),
      infostealerHits: new InfostealerRepo(h),
      infostealer: undefined as unknown as InfostealerService,
      hibpDomains: new HibpDomainsRepo(h, keys.settings),
      domainSearch: undefined as unknown as DomainSearchService,
      network: new NetworkRepo(h),
      networkService: undefined as unknown as NetworkService,
      domains: undefined as unknown as DomainService,
      devices: new DeviceService(new EndpointsRepo(h)),
      services: new ServicesService({ egress, meta, providers }),
      handles: undefined as unknown as HandleService,
      programs: undefined as unknown as ProgramService,
      achievements: undefined as unknown as AchievementService,
      legacy: undefined as unknown as LegacyService,
      apiTokens: undefined as unknown as ApiTokenService,
      oidc: new OidcService({
        h,
        config: config.oidc,
        publicUrl: config.publicUrl,
        demoMode: config.demoMode,
        fetch: config.oidc ? oidcFetch(config.oidc.issuer, opts.oidcSend) : undefined,
      }),
      brokers: new BrokerService({ h, egress, meta, providers, curated: loadCurated() }),
      connectedApps: new ConnectedAppsService({
        h,
        egress,
        providers,
        accounts: async (userId) =>
          (await accounts.forUser(userId)).map((a) => ({ domain: a.domain, status: a.status, tier: a.tier })),
      }),
      lookalikes: undefined as unknown as LookalikeService,
      oui: new OuiService(h, egress, providers),
      drillService: undefined as unknown as DrillService,
      // Assigned below with the breach service.
      accountService: undefined as unknown as AccountService,
      datasetSync: undefined as unknown as DatasetSync,
      findings: new FindingsRepo(h),
      checklist: new ChecklistRepo(h),
      notifications: new NotificationsRepo(h),
      notify: undefined as unknown as NotifyService,
      digest: undefined as unknown as DigestService,
      backups: new BackupService(h, config, keys.kek, { scryptLogN: opts.scryptLogN }),
      checklistCatalog: loadChecklist(),
      findingsService: undefined as unknown as FindingsService,
      households: new HouseholdsRepo(h),
      cliDevices: new CliDevicesRepo(h),
      householdService: undefined as unknown as HouseholdService,
      msp: undefined as unknown as MspService,
      weekService: undefined as unknown as WeekService,
      jobs,
      playbooks,
      // Assigned below: both need `ctx` for decryption.
      breachService: undefined as unknown as BreachService,
      worker: undefined as unknown as Worker,
      migration,
      setupCode: setupCompleteCache ? undefined : (config.setupToken ?? generateSetupCode()),
      ipHash: (ip) => blindIndex(keys.bidx, 'audit.ip', ip),
      userDek: (user) => unwrapKey(keys.kek, user.dekWrapped, { table: 'users', rowId: user.id }),
      async encryptFor(user, value, aad) {
        return Buffer.from(await encrypt(await ctx.userDek(user), value, aad));
      },
      async decryptFor(user, blob, aad) {
        return new TextDecoder().decode(await decrypt(await ctx.userDek(user), blob, aad));
      },
      async isSetupComplete() {
        if (setupCompleteCache) return true;
        // Set directly by the demo seed (no credential exists there) or by another code path.
        if ((await meta.get(META.setupComplete)) === 'true') {
          setupCompleteCache = true;
          ctx.setupCode = undefined;
          return true;
        }
        const admin = await users.firstAdmin();
        if (!admin) return false;
        const confirmed = (await meta.get(META.keyBackupConfirmedAt)) !== undefined;
        if (confirmed && (await credentials.hasUsableCredential(admin.id))) {
          await meta.set(META.setupComplete, 'true');
          setupCompleteCache = true;
          ctx.setupCode = undefined;
          return true;
        }
        return false;
      },
      async close() {
        await ctx.worker.stop();
        await h.close();
      },
    };
    ctx.datasetSync = new DatasetSync({ accounts, providers, meta, queue: jobs, egress });
    ctx.accountService = new AccountService({
      accounts,
      securityKeys,
      vault,
      identities,
      breaches,
      datasets: ctx.datasetSync,
      tiers,
      encryptFor: (u, v, a) => ctx.encryptFor(u, v, a),
      decryptFor: (u, b, a) => ctx.decryptFor(u, b, a),
    });
    ctx.drillService = new DrillService({
      drills: ctx.drills,
      accounts: ctx.accountService,
      accountsRepo: accounts,
      users,
      userIds: () => ctx.findings.userIds(),
    });
    ctx.findingsService = new FindingsService({
      repo: ctx.findings,
      accounts: ctx.accountService,
      accountsRepo: accounts,
      vault,
      identities,
      users,
      playbooks,
      checklist: ctx.checklist,
      catalog: ctx.checklistCatalog,
      householdReuse: (userId) => ctx.householdService.reuseCounts(userId),
      drills: (user, now) => ctx.drillService.facts(user, now),
      stealerHits: (userId) => ctx.infostealerHits.forUser(userId),
      network: (userId, now) => ctx.networkService.facts(userId, now),
      blast: async (user, accounts) => {
        const b = await blastFor(ctx, user, accounts);
        return new Map(
          b.nodes
            .filter((n) => n.accountId)
            .map((n) => [n.accountId!, { reach: n.reach, criticalReach: n.criticalReach }]),
        );
      },
      domains: (userId) => ctx.domains.facts(userId),
      devices: (userId) => ctx.devices.facts(userId),
      platforms: (userId) => ctx.connectedApps.facts(userId),
      brokerRequests: (userId, now) => ctx.brokers.facts(userId, now),
      handles: (userId) => ctx.handles.facts(userId),
      services: async (userId) => ((await users.byId(userId))?.role === 'admin' ? ctx.services.facts() : []),
      stealerHitOwnedBy: async (userId, id) => {
        const hit = await ctx.infostealerHits.ownedBy(userId, id);
        return hit && { set: (status, now) => ctx.infostealerHits.setStatus(hit, status, now) };
      },
    });
    ctx.weekService = new WeekService(ctx.findingsService);
    ctx.householdService = new HouseholdService({
      repo: ctx.households,
      users,
      credentials,
      findings: ctx.findingsService,
      findingsRepo: ctx.findings,
      week: ctx.weekService,
      vault,
      accounts,
      mspProvider: async () => (await ctx.msp.branding())?.name ?? null,
    });
    ctx.msp = new MspService({
      meta,
      households: ctx.households,
      users,
      credentials,
      findings: ctx.findingsService,
      findingsRepo: ctx.findings,
    });
    ctx.notify = new NotifyService({
      repo: ctx.notifications,
      users,
      providers,
      egress,
      queue: jobs,
      findings: ctx.findings,
      accounts,
      identities,
      publicUrl: config.publicUrl,
      demoMode: config.demoMode,
      smtpFrom: config.smtp?.from,
      mailer: opts.mailer ?? (config.smtp ? smtpMailer(config.smtp) : undefined),
      encryptFor: (u, v, a) => ctx.encryptFor(u, v, a),
      decryptFor: (u, b, a) => ctx.decryptFor(u, b, a),
      vapid: () => (vapid ??= loadVapid(meta, keys.settings)),
    });
    ctx.digest = new DigestService({
      channels: ctx.notifications,
      users,
      findings: ctx.findingsService,
      findingsRepo: ctx.findings,
      notify: (u, e, r, k) => ctx.notify.notify(u, e, r, k),
    });
    ctx.breachService = new BreachService({
      identities,
      breaches,
      users,
      providers,
      meta,
      queue: jobs,
      egress,
      plugins,
      decryptFor: (u, b, a) => ctx.decryptFor(u, b, a),
      rateGateMs: opts.rateGateMs,
      onNewBreaches: async (identityId, linkIds) => {
        const identity = await identities.byId(identityId);
        if (identity)
          await ctx.notify.notify(
            identity.userId,
            'identity_breach',
            { identityId, linkIds },
            `${identityId}:${[...linkIds].sort().join(',')}`,
          );
      },
      accounts: { all: () => accounts.allDomains() },
      // Each match becomes a finding (ADR 0014); notifications arrive in step 1.7.
      onServiceBreached: async (matches, added) => {
        const rows = await ctx.findingsService.recordServiceBreached(matches, added);
        for (const f of rows)
          await ctx.notify.notify(f.ownerId, 'service_breached', { findingId: f.id }, f.subjectId);
        for (const m of matches)
          await ctx.audit.append({
            action: 'breach.service_match',
            actor: null,
            target: m.accountId,
            meta: { breach: m.breachId },
          });
      },
    });
    ctx.infostealer = new InfostealerService({
      repo: ctx.infostealerHits,
      identities,
      users,
      providers,
      meta,
      queue: jobs,
      egress,
      encryptFor: (u, v, a) => ctx.encryptFor(u, v, a),
      decryptFor: (u, b, a) => ctx.decryptFor(u, b, a),
      rateGateMs: opts.rateGateMs?.hibp,
      onNewHits: async (userId, hitIds) => {
        await ctx.notify.notify(userId, 'infostealer_hit', {}, `${userId}:${[...hitIds].sort().join(',')}`);
      },
    });
    ctx.domainSearch = new DomainSearchService({
      repo: ctx.hibpDomains,
      providers,
      queue: jobs,
      egress,
      infostealer: ctx.infostealer,
      onNew: async (domain, pairs) => {
        for (const id of await users.adminIds())
          await ctx.notify.notify(id, 'domain_breach', {}, `${domain}:${pairs}:${Date.now()}`);
      },
    });
    const domainsRepo = new DomainsRepo(h);
    ctx.domains = new DomainService({
      repo: domainsRepo,
      households: ctx.households,
      egress,
      providers,
      notify: async (userIds, event, key) => {
        for (const id of userIds) await ctx.notify.notify(id, event, {}, key);
      },
      enqueue: async (kind, payload, dedupeKey) => !!(await jobs.enqueue(kind, payload, { dedupeKey })),
      lookalikes: (ids) => ctx.lookalikes.activeForDomains(ids),
      dropLookalikes: (id) => ctx.lookalikes.deleteForDomain(id),
      queueLookalikes: async (id, now) => {
        if (await ctx.lookalikes.enabled())
          await jobs.enqueue(
            JOB_LOOKALIKE_SCAN,
            { domainId: id },
            { dedupeKey: `${JOB_LOOKALIKE_SCAN}:${id}:new${now}` },
          );
      },
    });
    ctx.lookalikes = new LookalikeService({
      h,
      egress,
      providers,
      domains: domainsRepo,
      accounts: ctx.accounts,
      users: ctx.users,
      viewers: (row) => ctx.domains.viewers(row),
      notify: async (userIds, key) => {
        for (const id of userIds) await ctx.notify.notify(id, 'lookalike_found', {}, key);
      },
    });
    ctx.networkService = new NetworkService({
      repo: ctx.network,
      households: ctx.households,
      masterKey: masterKey.key,
      settingsKey: keys.settings,
      bidxKey: keys.bidx,
      vendor: (mac) => ctx.oui.vendor(mac),
      lists: loadNetLists(),
      outside: {
        enabled: async () => egress.enabled && !!(await providers.get('outside_check'))?.enabled,
        probe: (ip, ports) => egress.tcpProbe('outside_check', ip, ports),
        enqueue: async (kind, payload, dedupeKey) => !!(await jobs.enqueue(kind, payload, { dedupeKey })),
      },
      notify: async (userIds, event, key) => {
        for (const id of userIds) await ctx.notify.notify(id, event, {}, key);
      },
    });
    ctx.handles = new HandleService({
      h,
      egress,
      providers,
      identities,
      users,
      jobs,
      decrypt: (u, b, a) => ctx.decryptFor(u, b, a),
      accountDomains: async (userId) =>
        (await accounts.forUser(userId)).filter((a) => a.status === 'active').map((a) => a.domain),
      kick: () => void ctx.worker.drain(),
    });
    const programDefs = loadPrograms(new Set(ctx.checklistCatalog.map((i) => i.key)));
    ctx.achievements = new AchievementService({
      h,
      users,
      programsTotal: programDefs.length,
      facts: async (user, now) => {
        const ev = await ctx.findingsService.evaluate(user, now);
        const pe = h.t.programEnrollments;
        const [imports, done, checks, streak] = await Promise.all([
          h.db
            .select({ id: h.t.vaultImports.id })
            .from(h.t.vaultImports)
            .where(eq(h.t.vaultImports.userId, user.id))
            .limit(1),
          h.db
            .select({ k: pe.programKey })
            .from(pe)
            .where(and(eq(pe.userId, user.id), isNotNull(pe.completedAt))),
          programChecks(ctx, user.id),
          ctx.weekService.streak(user, now),
        ]);
        return {
          imports: imports.length,
          findings: ev.rows,
          criticalAccounts: [...ev.accounts.values()].filter(
            (a) => a.status === 'active' && a.tier === 'critical',
          ).length,
          total: ctx.findingsService.score(ev).total,
          streak,
          checks,
          programsCompleted: done.length,
          programsTotal: programDefs.length,
        };
      },
    });
    ctx.apiTokens = new ApiTokenService(
      h,
      async (action, actor, target) => void (await ctx.audit.append({ action, actor, target })),
    );
    ctx.legacy = new LegacyService({
      h,
      queue: jobs,
      users,
      emailBlocker: () => ctx.notify.emailBlocker(),
      sendEmail: (to, subject, text) => ctx.notify.sendEmail(to, subject, text),
      enabledChannels: async (userId) =>
        (await ctx.notifications.forUser(userId)).filter((c) => c.enabled).length,
      notify: (userId, event, refs, key) => ctx.notify.notify(userId, event, refs, key),
      kitData: async (user, now) => {
        const ids = await ctx.identities.forUser(user.id);
        return {
          accounts: (await ctx.accountService.list(user)).accounts,
          keys: await listSecurityKeys(ctx, user),
          identities: new Map(
            await Promise.all(
              ids.map(
                async (i) =>
                  [i.id, await ctx.decryptFor(user, i.valueEnc, identityAad(i.id))] as [string, string],
              ),
            ),
          ),
          drills: (await ctx.drillService.list(user, now)).history,
        };
      },
      audit: async (action, actor, target, meta) =>
        void (await ctx.audit.append({ action, actor, target, ...(meta ? { meta } : {}) })),
      encryptFor: (u, v, a) => ctx.encryptFor(u, v, a),
      decryptFor: (u, b, a) => ctx.decryptFor(u, b, a),
    });
    ctx.programs = new ProgramService({
      h,
      defs: programDefs,
      onComplete: (userId, _key, now) => ctx.achievements.programCompleted(userId, now),
      checklist: async (userId, now) => {
        const user = await users.byId(userId);
        if (!user) throw new HirzError('not_found');
        return (await ctx.findingsService.evaluate(user, now)).checklist;
      },
      checks: (userId) => programChecks(ctx, userId),
    });
    ctx.worker = new Worker({
      queue: jobs,
      handlers: {
        ...ctx.breachService.handlers,
        ...ctx.infostealer.handlers,
        ...ctx.domainSearch.handlers,
        ...ctx.networkService.handlers,
        ...ctx.domains.handlers,
        ...ctx.services.handlers,
        ...ctx.brokers.handlers,
        ...ctx.handles.handlers,
        ...ctx.lookalikes.handlers,
        ...ctx.oui.handlers,
        ...ctx.datasetSync.handlers,
        ...ctx.findingsService.handlers,
        ...ctx.drillService.handlers,
        ...ctx.householdService.handlers,
        ...ctx.achievements.handlers,
        ...ctx.legacy.handlers,
        ...ctx.notify.handlers,
        ...ctx.digest.handlers,
        ...ctx.backups.handlers,
        ...(config.demoMode ? { 'demo-reset': async () => void (await seedDemo(ctx)) } : {}),
      },
      schedules: [
        ...ctx.digest.schedules,
        ...ctx.breachService.schedules,
        ...ctx.infostealer.schedules,
        ...ctx.domainSearch.schedules,
        ...ctx.networkService.schedules,
        ...ctx.domains.schedules,
        ...ctx.services.schedules,
        ...ctx.brokers.schedules,
        ...ctx.lookalikes.schedules,
        ...ctx.oui.schedules,
        ...ctx.datasetSync.schedules,
        ...ctx.findingsService.schedules,
        ...ctx.drillService.schedules,
        ...ctx.householdService.schedules,
        ...ctx.achievements.schedules,
        ...ctx.legacy.schedules,
        ...ctx.backups.schedules,
        // Demo data resets nightly (ADR 0018).
        ...(config.demoMode
          ? [
              async (now: number) => [
                {
                  kind: 'demo-reset',
                  payload: {},
                  dedupeKey: `demo-reset:${new Date(now).toISOString().slice(0, 10)}`,
                  runAt: Math.floor(now / 86_400_000) * 86_400_000 + 3_600_000,
                },
              ],
            ]
          : []),
      ],
    });
    if (config.demoMode) await ensureDemo(ctx);
    return ctx;
  } catch (e) {
    await h.close();
    throw e;
  }
}
