import { newId } from '@hirz/db';
import {
  deriveFindings,
  findingKey,
  pillarCaps,
  type DerivedFinding,
  type Facts,
  type DomainFact,
  type DeviceFact,
  type PlatformFact,
  type BrokerOverdueFact,
  type NetworkFact,
} from '@hirz/findings';
import { explain, KINDS, score, type Candidate, type ScoringInput } from '@hirz/scoring';
import { compartments } from '../accounts/compartments.ts';
import type { Account, Checklist, Finding, FindingKind, Score, ServiceContainer, Tier } from '@hirz/shared';
import { carrierLocked, type AccountService } from '../accounts/service.ts';
import { autoChecks } from '../checklist/auto.ts';
import { isCustomized, profileOverrides } from '../profiles/overrides.ts';
import type { CatalogItem } from '../checklist/catalog.ts';
import type { ChecklistRepo } from '../repos/checklist.ts';
import type { ServiceBreachMatch, NewBreach } from '../breaches/match.ts';
import { planFor, type Playbook } from '../breaches/playbooks.ts';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import type { AccountsRepo } from '../repos/accounts.ts';
import type { FindingRow, FindingsRepo } from '../repos/findings.ts';
import type { BreachRow, IdentitiesRepo } from '../repos/identities.ts';
import type { UserRow, UsersRepo } from '../repos/users.ts';
import type { VaultRepo } from '../repos/vault.ts';
import { localDate } from './time.ts';

export const JOB_SCORE_SNAPSHOT = 'score-snapshot';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const COUNTED = new Set(['open', 'snoozed']);

type User = Pick<UserRow, 'id' | 'dekWrapped' | 'settingsJson' | 'timezone' | 'threatProfile'>;

export interface FindingsServiceDeps {
  repo: FindingsRepo;
  accounts: AccountService;
  accountsRepo: AccountsRepo;
  vault: VaultRepo;
  identities: IdentitiesRepo;
  users: UsersRepo;
  playbooks: Playbook[];
  checklist: ChecklistRepo;
  catalog: readonly CatalogItem[];
  /** household tag → other members holding it (ADR 0019); absent outside households. */
  householdReuse?: (userId: string) => Promise<Map<string, number>>;
  /** Reach per account in the blast-radius graph (ADR 0027). */
  blast?: (
    user: User,
    accounts: readonly Account[],
  ) => Promise<Map<string, { reach: number; criticalReach: number }>>;
  /** Resolve / reopen the hit behind an infostealer finding. */
  stealerHitOwnedBy?: (
    userId: string,
    id: string,
  ) => Promise<{ set(status: 'open' | 'resolved', now: number): Promise<void> } | undefined>;
  /** Home network facts (ADR 0024). */
  network?: (userId: string, now: number) => Promise<NetworkFact>;
  /** Owned domains and their checks (ADR 0025). */
  domains?: (userId: string) => Promise<DomainFact>;
  /** The user's devices (ADR 0030). */
  devices?: (userId: string) => Promise<DeviceFact[]>;
  /** Self-hosted services on the Hirz host (ADR 0031): instance admins only. */
  services?: (userId: string) => Promise<ServiceContainer[]>;
  /** Sign-in platforms with connected-apps reviews (ADR 0032). */
  platforms?: (userId: string) => Promise<PlatformFact[]>;
  /** Deletion requests past their reply deadline (ADR 0033). */
  brokerRequests?: (userId: string, now: number) => Promise<BrokerOverdueFact[]>;
  /** Own handles found on sites missing from the inventory (ADR 0034). */
  handles?: (userId: string) => Promise<{ identityId: string; label: string | null; count: number }[]>;
  /** Infostealer hits (ADR 0023). */
  stealerHits?: (userId: string) => Promise<
    {
      id: string;
      status: 'open' | 'acknowledged' | 'resolved';
      changedAt: number;
      history: { status: string; at: number }[];
    }[]
  >;
  /** Recovery drill facts per account (ADR 0022); also creates due drills. */
  drills?: (
    user: User,
    now: number,
  ) => Promise<Map<string, { dueAt: number | null; lastFailedAt: number | null }>>;
}

export interface Evaluation {
  rows: FindingRow[];
  input: ScoringInput;
  accounts: Map<string, Account>;
  breaches: Map<string, BreachRow>;
  checklist: Checklist;
}

/** Findings lifecycle, score and snapshots (ADR 0014). */
export class FindingsService {
  readonly d: FindingsServiceDeps;
  private readonly locks = new Map<string, Promise<unknown>>();
  constructor(deps: FindingsServiceDeps) {
    this.d = deps;
  }

  /** Serialise work per user so concurrent reads don't race on inserts. */
  withLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(userId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => undefined);
    this.locks.set(userId, settled);
    void settled.then(() => {
      if (this.locks.get(userId) === settled) this.locks.delete(userId);
    });
    return next;
  }

  private async gather(user: User, now: number) {
    const drills = (await this.d.drills?.(user, now)) ?? new Map();
    const hits = (await this.d.stealerHits?.(user.id)) ?? [];
    const network = await this.d.network?.(user.id, now);
    const domains = await this.d.domains?.(user.id);
    const devices = (await this.d.devices?.(user.id)) ?? [];
    const services = (await this.d.services?.(user.id)) ?? [];
    const platforms = (await this.d.platforms?.(user.id)) ?? [];
    const brokerOverdue = (await this.d.brokerRequests?.(user.id, now)) ?? [];
    const handleAccounts = (await this.d.handles?.(user.id)) ?? [];
    const { accounts } = await this.d.accounts.list(user, { withPrivate: false });
    const blast = (await this.d.blast?.(user, accounts)) ?? new Map();
    const { merged } = await this.d.vault.mergedEntries(user.id);
    const identities = await this.d.identities.forUser(user.id);
    const emails = identities.filter((i) => i.type === 'email');
    const comp = compartments(accounts, emails);
    const emailLabel = new Map(emails.map((i) => [i.id, i.label]));
    const links = await this.d.identities.breachesForUser(user.id);
    const imports = await this.d.vault.imports(user.id);
    const importedAt = new Map(imports.map((i) => [i.id, i.importedAt]));
    const shared = (await this.d.householdReuse?.(user.id)) ?? new Map<string, number>();
    const checklist = await this.checklistView(user, {
      imports: imports.length,
      reuseGroups: merged.map((e) => e.reuseGroup),
      criticalAccounts: accounts
        .filter((a) => a.status === 'active' && a.tier === 'critical')
        .map((a) => ({ methods: a.effectiveMethods, codesStored: a.recovery.codesStored })),
      monitoredEmails: identities.filter((i) => i.type === 'email' && i.monitor).length,
      phoneIds: identities.filter((i) => i.type === 'phone').map((i) => i.id),
      devices: devices.map((d) => ({ kind: d.kind, posture: d.posture })),
      now,
      ...(network
        ? {
            network: {
              wifi: network.wifi ?? [],
              routers: network.routers ?? [],
              routerSettings: network.routerSettings ?? [],
            },
          }
        : {}),
    });
    const facts: Facts = {
      now,
      accounts: accounts.map((a) => ({
        id: a.id,
        domain: a.domain,
        tier: a.tier,
        status: a.status,
        methods: a.effectiveMethods,
        smsFallback: a.smsFallback,
        site: a.site,
        hardening: a.hardening,
        siteBreaches: a.knownBreaches.map((b) => ({ breachDate: b.breachDate })),
        updatedAt: a.updatedAt,
        keys: a.keyIds.length,
        codesStored: a.recovery.codesStored,
        drill: drills.get(a.id),
        blast: blast.get(a.id),
      })),
      entries: merged.map((e) => ({
        id: e.id,
        accountId: e.accountId,
        strength: e.strength,
        pwnedCount: e.pwnedCount,
        reuseGroup: e.reuseGroup,
        householdReuse: e.householdReuseTag ? (shared.get(e.householdReuseTag) ?? 0) : 0,
        urlInsecure: e.urlInsecure,
        pwModifiedAt: e.pwModifiedAt,
        importedAt: importedAt.get(e.importId) ?? now,
      })),
      monitoredIdentities: identities.filter((i) => i.type === 'email' && i.monitor).length,
      checklist: {
        answered: checklist.answered,
        items: checklist.view.items.map((i) => ({
          key: i.key,
          weight: i.weight,
          applicable: i.applicable,
          state: i.state,
        })),
      },
      network,
      sharedCriticalEmails: comp.sharedWithCritical.map((id) => ({
        identityId: id,
        label: emailLabel.get(id) ?? null,
        normal: comp.emails.find((e) => e.identityId === id)!.normal,
      })),
      ...(domains ? { domains } : {}),
      devices,
      services,
      platforms,
      brokerOverdue,
      handleAccounts,
      // A status change also counts as a change (a reopened hit reopens a user-resolved finding).
      stealerHits: hits.map((h) => ({
        id: h.id,
        status: h.status,
        changedAt: Math.max(h.changedAt, h.history.at(-1)?.at ?? 0),
      })),
      breachLinks: links.map(({ link, breach }) => ({
        id: link.id,
        status: link.status,
        dataClasses: breach.dataClasses,
        flags: breach.flags,
        changedAt: link.history.at(-1)?.at ?? link.firstSeen,
      })),
    };
    return {
      facts,
      checklist: checklist.view,
      accounts: new Map(accounts.map((a) => [a.id, a])),
      breaches: new Map(links.map(({ link, breach }) => [link.id, breach])),
    };
  }

  /** Apply the ADR 0014 lifecycle to stored findings. Returns the rows as they are now. */
  private async apply(
    userId: string,
    existing: FindingRow[],
    derived: DerivedFinding[],
    live: Set<string>,
    now: number,
  ) {
    const byKey = new Map(existing.map((r) => [findingKey(r), r]));
    const present = new Set<string>();
    const inserts: FindingRow[] = [];
    const out: FindingRow[] = [];
    const save = async (row: FindingRow, patch: Partial<FindingRow>) => {
      if (Object.keys(patch).length) await this.d.repo.update(row.id, patch);
      out.push({ ...row, ...patch });
    };
    const reopen = { status: 'open' as const, resolvedAt: null, resolvedBy: null, snoozedUntil: null };

    for (const d of derived) {
      const key = findingKey(d);
      present.add(key);
      const severity = Math.round(d.severity * 1000);
      const row = byKey.get(key);
      if (!row) {
        inserts.push({
          id: newId('fnd'),
          ownerType: 'user',
          ownerId: userId,
          pillar: d.pillar,
          kind: d.kind,
          severity,
          tier: d.tier,
          subjectType: d.subjectType,
          subjectId: d.subjectId,
          detailsJson: d.details,
          status: 'open',
          resolvedBy: null,
          factsAt: d.factsAt,
          firstSeen: now,
          lastSeen: now,
          resolvedAt: null,
          snoozedUntil: null,
        });
        continue;
      }
      const patch: Partial<FindingRow> = {};
      if (row.severity !== severity) patch.severity = severity;
      if (row.tier !== d.tier) patch.tier = d.tier;
      if (row.factsAt !== d.factsAt) patch.factsAt = d.factsAt;
      if (JSON.stringify(row.detailsJson) !== JSON.stringify(d.details)) patch.detailsJson = d.details;
      if (now - row.lastSeen > HOUR || Object.keys(patch).length) patch.lastSeen = now;
      if (row.status === 'snoozed' && (row.snoozedUntil ?? 0) <= now) Object.assign(patch, reopen);
      if (row.status === 'resolved' && (row.resolvedBy !== 'user' || d.factsAt > (row.resolvedAt ?? 0)))
        Object.assign(patch, reopen);
      await save(row, patch);
    }
    for (const row of existing) {
      if (present.has(findingKey(row))) continue;
      const patch: Partial<FindingRow> = {};
      const isEvent = row.kind === 'service_breached';
      const gone = isEvent ? !live.has(row.subjectId.split(':')[0]!) : true;
      if (COUNTED.has(row.status) && gone)
        Object.assign(patch, { status: 'resolved', resolvedBy: 'auto', resolvedAt: now, snoozedUntil: null });
      else if (row.status === 'snoozed' && (row.snoozedUntil ?? 0) <= now)
        Object.assign(patch, { status: 'open', snoozedUntil: null });
      await save(row, patch);
    }
    await this.d.repo.insert(inserts);
    return [...out, ...inserts];
  }

  async evaluate(user: User, now = Date.now()): Promise<Evaluation> {
    return this.withLock(user.id, async () => {
      const g = await this.gather(user, now);
      const live = new Set([...g.accounts.values()].filter((a) => a.status === 'active').map((a) => a.id));
      const rows = await this.apply(
        user.id,
        await this.d.repo.forUser(user.id),
        deriveFindings(g.facts),
        live,
        now,
      );
      const counted = rows.filter((r) => COUNTED.has(r.status));
      const serviceTiers = counted.filter((r) => r.kind === 'service_breached').map((r) => r.tier as Tier);
      const input: ScoringInput = {
        findings: counted.map((r) => ({
          id: r.id,
          kind: r.kind as FindingKind,
          severity: r.severity / 1000,
          tier: r.tier as Tier,
        })),
        caps: pillarCaps(g.facts, serviceTiers),
        profile: user.threatProfile as ScoringInput['profile'],
        pillarMultipliers: profileOverrides(user).pillars,
      };
      const s = score(input);
      await this.d.repo.upsertSnapshot({
        id: newId('scs'),
        ownerType: 'user',
        ownerId: user.id,
        date: localDate(now, user.timezone),
        total: s.total === null ? null : Math.round(s.total * 100),
        coverage: Math.round(s.coverage),
        pillarsJson: Object.fromEntries(s.pillars.map((p) => [p.pillar, p.score])),
        createdAt: now,
      });
      return { rows, input, accounts: g.accounts, breaches: g.breaches, checklist: g.checklist };
    });
  }

  score(ev: Evaluation): Score {
    return { ...score(ev.input), profile: ev.input.profile };
  }

  /** Checklist with profile filtering and auto-checks applied (ADR 0015). */
  private async checklistView(
    user: User,
    f: Omit<Parameters<typeof autoChecks>[0], 'carrierLocked'>,
  ): Promise<{ view: Checklist; answered: boolean }> {
    const auto = autoChecks({ ...f, carrierLocked: carrierLocked(user) });
    const progress = await this.d.checklist.forUser(user.id);
    const profile = user.threatProfile as Checklist['profile'];
    const overrides = profileOverrides(user);
    const items = this.d.catalog.map((c) => {
      const autoDone = c.auto !== null && auto[c.auto];
      const o = overrides.items[c.key] ?? {};
      const defaultApplicable = c.profiles.includes(profile);
      return {
        key: c.key,
        section: c.section,
        priority: c.priority,
        weight: o.weight ?? c.weight,
        effortMinutes: c.effortMinutes,
        applicable: o.applicable ?? defaultApplicable,
        state: autoDone ? ('done' as const) : (progress.get(c.key)?.state ?? 'todo'),
        autoDone,
        auto: c.auto,
        defaultWeight: c.weight,
        defaultApplicable,
        overridden: o.weight !== undefined || o.applicable !== undefined,
      };
    });
    const applicable = items.filter((i) => i.applicable && i.state !== 'na');
    return {
      view: {
        profile,
        customized: isCustomized(overrides),
        items,
        progress: {
          done: applicable.filter((i) => i.state === 'done').length,
          applicable: applicable.length,
        },
      },
      // Only the user's own answers mean "the checklist has data": an auto-tick from an import must not
      // pull a never-opened checklist (mostly to-do) into the score.
      answered: items.some((i) => i.applicable && progress.has(i.key)),
    };
  }

  effortFor(ev: Evaluation, row: FindingRow): number {
    if (row.kind === 'checklist_item') {
      const item = this.d.catalog.find((c) => c.key === row.subjectId);
      if (item) return item.effortMinutes;
    }
    if (row.kind === 'breach_unresolved') {
      const b = ev.breaches.get(row.subjectId);
      const p = b ? planFor(this.d.playbooks, b)[0] : undefined;
      if (p) return p.effortMinutes;
    }
    return KINDS[row.kind as FindingKind].effortMinutes;
  }

  candidates(ev: Evaluation, exclude: Set<string>): Candidate[] {
    return ev.rows
      .filter((r) => r.status === 'open' && !exclude.has(r.id))
      .map((r) => ({
        id: r.id,
        kind: r.kind as FindingKind,
        severity: r.severity / 1000,
        tier: r.tier as Tier,
        effortMinutes: this.effortFor(ev, r),
      }));
  }

  /** API shape, with display data joined at read time (details never hold personal text). */
  present(ev: Evaluation, rows: FindingRow[]): Finding[] {
    const lost = explain(ev.input);
    return rows.map((r) => {
      const accountId =
        r.subjectType === 'account'
          ? r.subjectId
          : r.subjectType === 'account_breach'
            ? r.subjectId.split(':')[0]!
            : null;
      const acc = accountId ? ev.accounts.get(accountId) : undefined;
      const breach = r.subjectType === 'identity_breach' ? ev.breaches.get(r.subjectId) : undefined;
      const passkeyKind = r.kind === 'passkey_unused' || r.kind === 'crit_phishing_resistant';
      return {
        id: r.id,
        pillar: r.pillar as Finding['pillar'],
        kind: r.kind as FindingKind,
        severity: r.severity / 1000,
        tier: r.tier as Tier,
        status: r.status,
        subject: {
          type: r.subjectType as Finding['subject']['type'],
          id: r.subjectId,
          // Network findings carry a display label (LAN IP, agent name) in their details (ADR 0024).
          label:
            acc?.label ??
            breach?.title ??
            (typeof r.detailsJson.label === 'string' ? r.detailsJson.label : null),
          domain: acc?.domain ?? breach?.domain ?? null,
          accountId: acc ? acc.id : null,
        },
        details: r.detailsJson,
        fixUrl:
          (r.kind === 'acc_dormant' ? acc?.site.deletion?.url : undefined) ??
          (passkeyKind ? acc?.site.passkeys?.documentation : undefined) ??
          acc?.site.twofa?.documentation ??
          null,
        pointsLost: lost.get(r.id) ?? 0,
        firstSeen: r.firstSeen,
        lastSeen: r.lastSeen,
        resolvedAt: r.resolvedAt,
        snoozedUntil: r.snoozedUntil,
      };
    });
  }

  /** Resolve / reopen by the user; breach findings carry the identity-breach link along. */
  async setStatus(
    user: User,
    row: FindingRow,
    status: 'resolved' | 'open' | 'ignored' | 'snoozed',
    now = Date.now(),
    snoozeDays = 0,
  ) {
    const patch: Partial<FindingRow> =
      status === 'resolved'
        ? { status, resolvedBy: 'user', resolvedAt: now, snoozedUntil: null }
        : status === 'snoozed'
          ? { status, snoozedUntil: now + snoozeDays * DAY }
          : { status, resolvedBy: null, resolvedAt: null, snoozedUntil: null };
    await this.d.repo.update(row.id, patch);
    if (row.kind === 'checklist_item') {
      // The finding mirrors the checklist answer: fixed = done, ignored = not applicable.
      const state =
        status === 'resolved' ? 'done' : status === 'ignored' ? 'na' : status === 'open' ? 'todo' : null;
      if (state) await this.d.checklist.set(user.id, row.subjectId, state, now);
    }
    if (row.kind === 'infostealer_hit' && (status === 'resolved' || status === 'open')) {
      const hit = await this.d.stealerHitOwnedBy?.(user.id, row.subjectId);
      if (hit) await hit.set(status, now);
    }
    if (row.kind === 'breach_unresolved' && (status === 'resolved' || status === 'open')) {
      const link = await this.d.identities.linkOwnedBy(user.id, row.subjectId);
      if (link) await this.d.identities.setLinkStatus(link, status === 'resolved' ? 'resolved' : 'open', now);
    }
  }

  /** "A service you use was breached" (ADR 0011) becomes an event finding per (account, breach). */
  async recordServiceBreached(
    matches: ServiceBreachMatch[],
    added: NewBreach[],
    now = Date.now(),
  ): Promise<FindingRow[]> {
    const names = new Map(added.map((b) => [b.id, b.name]));
    const rows: FindingRow[] = [];
    for (const m of matches) {
      const acc = await this.d.accountsRepo.ownedBy(m.userId, m.accountId);
      if (!acc) continue;
      rows.push({
        id: newId('fnd'),
        ownerType: 'user',
        ownerId: m.userId,
        pillar: KINDS.service_breached.pillar,
        kind: 'service_breached',
        severity: Math.round(KINDS.service_breached.severity * 1000),
        tier: acc.tier,
        subjectType: 'account_breach',
        subjectId: `${m.accountId}:${m.breachId}`,
        detailsJson: { breach: names.get(m.breachId) ?? null },
        status: 'open',
        resolvedBy: null,
        factsAt: now,
        firstSeen: now,
        lastSeen: now,
        resolvedAt: null,
        snoozedUntil: null,
      });
    }
    await this.d.repo.insert(rows);
    return rows;
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_SCORE_SNAPSHOT]: async () => {
      for (const id of await this.d.repo.userIds()) {
        const user = await this.d.users.byId(id);
        if (user) await this.evaluate(user);
      }
    },
  };

  /** Nightly (02:00 UTC) snapshot for every user, so history has a point even on quiet days. */
  readonly schedules: Schedule[] = [
    async (now) => {
      const start = Math.floor(now / DAY) * DAY;
      return [
        {
          kind: JOB_SCORE_SNAPSHOT,
          payload: {},
          dedupeKey: `${JOB_SCORE_SNAPSHOT}:${new Date(now).toISOString().slice(0, 10)}`,
          runAt: start + 2 * HOUR,
        },
      ];
    },
  ];
}
