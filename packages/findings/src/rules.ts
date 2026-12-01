import {
  DEVICE_CHECK_KIND,
  DEVICE_REVIEW_DAYS,
  APP_REVIEW_DAYS,
  DRILL_GRACE_DAYS,
  RISKY_PORTS,
  SERVICE_ISSUE_KIND,
  checksFor,
  type DeviceKind,
  type ServiceContainer,
  type DevicePosture,
  type DomainChecks,
} from '@hirz/shared';
import {
  BREACH_CLASS_SEVERITY,
  BREACH_DEFAULT_SEVERITY,
  BREACH_FLAG_SEVERITY,
  CRITICAL_SMS_FALLBACK_CAP,
  KINDS,
  STALE_MONTHS,
  TIER_MULTIPLIER,
  TWOFA_FACTOR,
  TWOFA_STRONG,
} from '@hirz/scoring';
import type {
  CheckItem,
  CheckState,
  FindingKind,
  Pillar,
  SiteSupport,
  SubjectType,
  Tier,
  TwofaMethod,
} from '@hirz/shared';

/** Facts → findings (PLAN §2, §8, ADR 0014). Pure: the server gathers the facts. */

export interface AccountFact {
  id: string;
  domain: string;
  tier: Tier;
  status: 'active' | 'dormant' | 'deleted';
  /** Effective methods (declared ∪ vault). */
  methods: readonly TwofaMethod[];
  smsFallback: boolean;
  site: SiteSupport;
  /** ADR 0013 checklist; null unless the account is critical. */
  hardening: readonly { item: CheckItem; state: CheckState }[] | null;
  /** Catalog breaches of this site, with their breach date (YYYY-MM-DD). */
  siteBreaches: readonly { breachDate: string | null }[];
  updatedAt: number;
  /** Enrolled security keys / passkey providers (ADR 0022). */
  keys?: number;
  /** Accounts this one can take over (ADR 0027 blast radius). */
  blast?: { reach: number; criticalReach: number };
  /** Recovery codes stored (a way back in without a key). */
  codesStored?: boolean;
  /** Recovery drills (ADR 0022): the pending drill's due date and the latest completed drill. */
  drill?: { dueAt: number | null; lastFailedAt: number | null };
}

export interface EntryFact {
  id: string;
  accountId: string | null;
  strength: number | null;
  pwnedCount: number | null;
  reuseGroup: string | null;
  /** Other household members whose vault holds the same password (ADR 0019); 0 outside households. */
  householdReuse?: number;
  urlInsecure: boolean;
  pwModifiedAt: number | null;
  /** When the import holding this entry was made. */
  importedAt: number;
}

export interface BreachLinkFact {
  id: string;
  status: 'open' | 'acknowledged' | 'resolved';
  dataClasses: readonly string[];
  flags: Readonly<Record<string, boolean>>;
  /** Last status change of the link (a reopened link reopens a user-resolved finding). */
  changedAt: number;
}

/** One checklist item after profile filtering and auto-checks (ADR 0015). */
export interface ChecklistFact {
  key: string;
  weight: number;
  applicable: boolean;
  state: 'todo' | 'done' | 'na';
}

/** An infostealer hit (ADR 0023). */
export interface StealerHitFact {
  id: string;
  status: 'open' | 'acknowledged' | 'resolved';
  /** Last time its details or status changed. */
  changedAt: number;
}

/** Home network facts for one user (ADR 0024): consented networks with a baseline. */
export interface NetworkFact {
  networks: number;
  /** `label`: the device's LAN IP (stored plain anyway) for display. */
  devices: readonly { id: string; label: string; trusted: boolean | null; riskyPorts: readonly number[] }[];
  agentsOffline: readonly { id: string; label: string }[];
  /** Router facts per network (ADR 0024 amendment 2.6b). */
  routers?: readonly { networkId: string; label: string; upnp: boolean; openMappings: number }[];
  /** Latest check from outside per network (ADR 0024 amendment 2.6e). */
  outside?: readonly {
    networkId: string;
    label: string;
    openPorts: readonly number[];
    /** Admin-type ports open with no UPnP forward behind them (likely the router itself). */
    adminPorts: readonly number[];
    at: number;
  }[];
  /** Router settings entered by a manager (ADR 0024 amendment 2.6d). */
  routerSettings?: readonly {
    networkId: string;
    label: string;
    remoteAdmin: 'yes' | 'no' | 'unknown';
    autoUpdate: 'yes' | 'no' | 'unknown';
    firmwareUpdatedAt: number | null;
  }[];
  /** Wi-Fi and placement facts per network (ADR 0024 amendment 2.6c). */
  wifi?: readonly {
    networkId: string;
    label: string;
    security: 'wpa3' | 'wpa2' | 'wpa' | 'wep' | 'open' | 'unknown';
    wps: 'yes' | 'no' | 'unknown';
    guestNetwork: 'yes' | 'no' | 'unknown';
    /** The router's manufacturer is on Hirz's shared-default-password list. */
    defaultPasswordRisk: boolean;
    iotDevices: number;
  }[];
}

/** Owned domains and their latest DNS checks (ADR 0025). */
export interface DomainFact {
  domains: readonly { id: string; name: string; checks: DomainChecks | null }[];
  /** Registered lookalikes of owned domains (amendment 2.7c). */
  lookalikes?: readonly {
    id: string;
    domainId: string;
    target: string;
    candidate: string;
    technique: string;
  }[];
}

/** A device with its guided-check answers or agent check-in (ADR 0030). */
export interface DeviceFact {
  id: string;
  name: string;
  kind: DeviceKind;
  posture: DevicePosture;
  reviewedAt: number | null;
  /** When the answers last changed. */
  updatedAt: number;
}

export interface Facts {
  now: number;
  /** Absent or `answered: false` → the Checklist pillar has no data yet. */
  checklist?: { answered: boolean; items: readonly ChecklistFact[] };
  staleMonths?: number;
  accounts: readonly AccountFact[];
  entries: readonly EntryFact[];
  monitoredIdentities: number;
  breachLinks: readonly BreachLinkFact[];
  stealerHits?: readonly StealerHitFact[];
  network?: NetworkFact;
  domains?: DomainFact;
  /** Email identities shared by a critical account and several everyday ones (ADR 0028). */
  sharedCriticalEmails?: readonly { identityId: string; label: string | null; normal: number }[];
  devices?: readonly DeviceFact[];
  /** Containers with issues on the Hirz host (ADR 0031); only for instance admins. */
  services?: readonly Pick<ServiceContainer, 'name' | 'product' | 'ports' | 'issues'>[];
  platforms?: readonly PlatformFact[];
  brokerOverdue?: readonly BrokerOverdueFact[];
  /** Own handles found on sites not in the inventory (ADR 0034). */
  handleAccounts?: readonly { identityId: string; label: string | null; count: number }[];
}

/** A deletion request to a data broker past its reply deadline (ADR 0033). */
export interface BrokerOverdueFact {
  id: string;
  brokerName: string;
  law: string;
  followUpAt: number;
}

/** A sign-in platform the user has an account on (ADR 0032). */
export interface PlatformFact {
  platform: string;
  name: string;
  tier: Tier;
  reviewedAt: number | null;
}

export interface DerivedFinding {
  kind: FindingKind;
  pillar: Pillar;
  severity: number;
  tier: Tier;
  subjectType: SubjectType;
  subjectId: string;
  details: Record<string, string | number | boolean | null>;
  /** When the facts behind it last changed (ADR 0014: user resolutions older than this reopen). */
  factsAt: number;
}

export const findingKey = (f: { kind: string; subjectType: string; subjectId: string }) =>
  `${f.kind}|${f.subjectType}|${f.subjectId}`;

const DAY = 86_400_000;
const MONTH = 30.44 * DAY;

/** Firmware older than this without auto-updates is a finding (ADR 0024 amendment 2.6d). */
export const FIRMWARE_STALE_MS = 365 * DAY;
type FirmwareFact = { autoUpdate: 'yes' | 'no' | 'unknown'; firmwareUpdatedAt: number | null };
const firmwareKnown = (r: FirmwareFact) => r.autoUpdate === 'yes' || r.firmwareUpdatedAt !== null;
export const firmwareStale = (r: FirmwareFact, now: number) =>
  r.autoUpdate !== 'yes' && r.firmwareUpdatedAt !== null && now - r.firmwareUpdatedAt > FIRMWARE_STALE_MS;

/** Best 2FA factor (PLAN §8), with the critical-account SMS fallback cap. */
export function twofaStrength(a: Pick<AccountFact, 'methods' | 'smsFallback' | 'tier'>): number {
  const best = Math.max(TWOFA_FACTOR.none, ...a.methods.map((m) => TWOFA_FACTOR[m]));
  return a.tier === 'critical' && a.smsFallback ? Math.min(best, CRITICAL_SMS_FALLBACK_CAP) : best;
}

export function breachSeverity(b: Pick<BreachLinkFact, 'dataClasses' | 'flags'>): number {
  let s = BREACH_DEFAULT_SEVERITY;
  for (const c of b.dataClasses)
    s = Math.max(s, BREACH_CLASS_SEVERITY[c.toLowerCase()] ?? BREACH_DEFAULT_SEVERITY);
  for (const [flag, v] of Object.entries(BREACH_FLAG_SEVERITY)) if (b.flags[flag]) s = Math.max(s, v);
  return s;
}

/** An account is in 2FA scope when 2FA is known to be supported, it is critical, or any method is set. */
const inTwofaScope = (a: AccountFact) =>
  a.status === 'active' &&
  ((a.site.twofa?.methods.length ?? 0) > 0 ||
    !!a.site.passkeys ||
    a.tier === 'critical' ||
    a.methods.length > 0);

const CRIT_KIND: Record<CheckItem, FindingKind> = {
  phishing_resistant: 'crit_phishing_resistant',
  recovery_codes: 'crit_recovery_codes',
  recovery_contact: 'crit_recovery_contact',
  no_sms: 'crit_sms',
};

export function deriveFindings(facts: Facts): DerivedFinding[] {
  const out = new Map<string, DerivedFinding>();
  const add = (f: Omit<DerivedFinding, 'pillar'> & { pillar?: Pillar }) => {
    const full = { ...f, pillar: KINDS[f.kind].pillar };
    const k = findingKey(full);
    const cur = out.get(k);
    // Several entries can map to one account: keep the worst, the latest facts.
    if (!cur || full.severity > cur.severity)
      out.set(k, { ...full, factsAt: Math.max(full.factsAt, cur?.factsAt ?? 0) });
    else cur.factsAt = Math.max(cur.factsAt, full.factsAt);
  };
  const accounts = new Map(facts.accounts.map((a) => [a.id, a]));
  const live = (id: string | null) => {
    const a = id ? accounts.get(id) : undefined;
    return a && a.status !== 'active' ? null : a;
  };

  // ---- Passwords ----
  const reuseCounts = new Map<string, number>();
  for (const e of facts.entries)
    if (e.reuseGroup) reuseCounts.set(e.reuseGroup, (reuseCounts.get(e.reuseGroup) ?? 0) + 1);
  const staleMs = (facts.staleMonths ?? STALE_MONTHS) * MONTH;
  for (const e of facts.entries) {
    const acct = live(e.accountId);
    if (acct === null) continue; // account dormant or deleted: not counted
    const tier = acct?.tier ?? 'normal';
    const subject = acct
      ? { subjectType: 'account' as const, subjectId: acct.id }
      : { subjectType: 'entry' as const, subjectId: e.id };
    const base = { tier, ...subject, factsAt: e.importedAt };
    const sev = (k: FindingKind) => KINDS[k].severity;
    if ((e.pwnedCount ?? 0) > 0)
      add({ ...base, kind: 'pw_breached', severity: sev('pw_breached'), details: { count: e.pwnedCount } });
    const reused = e.reuseGroup ? (reuseCounts.get(e.reuseGroup) ?? 0) : 0;
    if (reused > 1)
      add({
        ...base,
        kind: 'pw_reused',
        severity: sev('pw_reused'),
        details: { count: reused, group: e.reuseGroup },
      });
    if ((e.householdReuse ?? 0) > 0)
      add({
        ...base,
        kind: 'pw_household_reused',
        severity: sev('pw_household_reused'),
        details: { members: e.householdReuse! },
      });
    if (e.strength !== null && e.strength <= 2)
      add({ ...base, kind: 'pw_weak', severity: sev('pw_weak'), details: { strength: e.strength } });
    if (e.urlInsecure)
      add({ ...base, kind: 'pw_insecure_url', severity: sev('pw_insecure_url'), details: {} });
    if (e.pwModifiedAt !== null && facts.now - e.pwModifiedAt > staleMs)
      add({ ...base, kind: 'pw_stale', severity: sev('pw_stale'), details: { modifiedAt: e.pwModifiedAt } });
    // "Changed since breach": the site was breached after this password was last changed.
    if (acct && e.pwModifiedAt !== null) {
      const after = acct.siteBreaches
        .map((b) => (b.breachDate ? Date.parse(b.breachDate) : NaN))
        .filter((t) => Number.isFinite(t) && t > e.pwModifiedAt!);
      if (after.length)
        add({
          ...base,
          kind: 'pw_changed_since_breach',
          severity: sev('pw_changed_since_breach'),
          details: { breachedAt: Math.max(...after) },
        });
    }
  }

  // ---- 2FA coverage and critical accounts ----
  for (const a of facts.accounts) {
    if (a.status !== 'active') continue;
    const base = { tier: a.tier, subjectType: 'account' as const, subjectId: a.id, factsAt: a.updatedAt };
    if (inTwofaScope(a)) {
      const strength = twofaStrength(a);
      if (strength === 0) add({ ...base, kind: 'twofa_missing', severity: 1, details: {} });
      else if (strength < TWOFA_STRONG)
        add({ ...base, kind: 'twofa_weak', severity: Math.round((1 - strength) * 1000) / 1000, details: {} });
      if (a.site.passkeys && !a.methods.includes('passkey'))
        add({ ...base, kind: 'passkey_unused', severity: KINDS.passkey_unused.severity, details: {} });
    }
    for (const h of a.hardening ?? []) {
      if (h.state !== 'todo') continue;
      const kind = CRIT_KIND[h.item];
      add({ ...base, kind, severity: KINDS[kind].severity, details: {} });
    }
    // One key and no other way back in: losing it locks the user out (ADR 0022).
    if (
      a.tier === 'critical' &&
      a.keys === 1 &&
      !a.codesStored &&
      !a.methods.some((m) => m === 'totp' || m === 'push')
    )
      add({ ...base, kind: 'crit_single_key', severity: KINDS.crit_single_key.severity, details: {} });
    // Recovery fire drills (ADR 0022). Only critical accounts get drills.
    if (a.tier === 'critical' && a.drill) {
      const { dueAt, lastFailedAt } = a.drill;
      if (dueAt !== null && facts.now - dueAt > DRILL_GRACE_DAYS * DAY)
        add({
          ...base,
          kind: 'drill_overdue',
          severity: KINDS.drill_overdue.severity,
          details: { dueAt },
          factsAt: dueAt,
        });
      if (lastFailedAt !== null)
        add({
          ...base,
          kind: 'drill_failed',
          severity: KINDS.drill_failed.severity,
          details: {},
          factsAt: lastFailedAt,
        });
    }
  }

  // ---- Identity exposure ----
  for (const b of facts.breachLinks) {
    if (b.status === 'resolved') continue;
    add({
      kind: 'breach_unresolved',
      severity: breachSeverity(b),
      tier: 'high',
      subjectType: 'identity_breach',
      subjectId: b.id,
      details: {},
      factsAt: b.changedAt,
    });
  }

  for (const h of facts.stealerHits ?? []) {
    if (h.status === 'resolved') continue;
    add({
      kind: 'infostealer_hit',
      severity: KINDS.infostealer_hit.severity,
      tier: 'high',
      subjectType: 'infostealer_hit',
      subjectId: h.id,
      details: {},
      factsAt: h.changedAt,
    });
  }

  // ---- Dormant accounts (ADR 0028): marked unused, not yet deleted ----
  for (const a of facts.accounts)
    if (a.status === 'dormant')
      add({
        kind: 'acc_dormant',
        severity: KINDS.acc_dormant.severity,
        tier: a.tier,
        subjectType: 'account',
        subjectId: a.id,
        details: { difficulty: a.site.deletion?.difficulty ?? null },
        factsAt: 0,
      });

  for (const e of facts.sharedCriticalEmails ?? [])
    add({
      kind: 'id_critical_email_shared',
      severity: KINDS.id_critical_email_shared.severity,
      tier: 'critical',
      subjectType: 'identity',
      subjectId: e.identityId,
      // The identity's own label only: the address itself stays encrypted.
      details: { label: e.label, count: e.normal },
      factsAt: 0,
    });

  // ---- Devices (ADR 0030): each "no" is a finding; unknown answers aren't ----
  for (const d of facts.devices ?? []) {
    const base = { tier: 'high' as const, subjectType: 'device' as const, subjectId: d.id };
    for (const c of checksFor(d.kind))
      if (d.posture[c] === 'no') {
        const kind = DEVICE_CHECK_KIND[c];
        add({
          ...base,
          kind,
          severity: KINDS[kind].severity,
          details: { label: d.name },
          factsAt: d.updatedAt,
        });
      }
    const due = d.reviewedAt === null || facts.now - d.reviewedAt > DEVICE_REVIEW_DAYS * DAY;
    if (due)
      add({
        ...base,
        kind: 'dev_review_due',
        severity: KINDS.dev_review_due.severity,
        details: { label: d.name, never: d.reviewedAt === null },
        factsAt: d.reviewedAt ?? 0,
      });
  }

  // ---- Self-hosted services (ADR 0031) ----
  for (const c of facts.services ?? []) {
    const exposed = c.ports
      .filter((p) => p.ip === '' || p.ip === '0.0.0.0' || p.ip === '::')
      .map((p) => p.hostPort)
      .join(', ');
    for (const issue of c.issues) {
      const kind = SERVICE_ISSUE_KIND[issue];
      add({
        kind,
        severity: KINDS[kind].severity,
        tier: 'high',
        subjectType: 'container',
        subjectId: c.name,
        details: { label: c.name, product: c.product, ports: exposed },
        factsAt: 0,
      });
    }
  }

  // ---- Connected apps (ADR 0032): review each sign-in platform twice a year ----
  for (const p of facts.platforms ?? [])
    if (p.reviewedAt === null || facts.now - p.reviewedAt > APP_REVIEW_DAYS * DAY)
      add({
        kind: 'apps_review_due',
        severity: KINDS.apps_review_due.severity,
        tier: p.tier,
        subjectType: 'platform',
        subjectId: p.platform,
        details: { label: p.name, never: p.reviewedAt === null },
        factsAt: p.reviewedAt ?? 0,
      });

  // ---- Data brokers (ADR 0033): no answer by the legal deadline ----
  for (const r of facts.brokerOverdue ?? [])
    add({
      kind: 'broker_reply_overdue',
      severity: KINDS.broker_reply_overdue.severity,
      tier: 'normal',
      subjectType: 'broker_request',
      subjectId: r.id,
      details: { label: r.brokerName, law: r.law },
      factsAt: r.followUpAt,
    });

  // ---- Username exposure (ADR 0034): accounts you may have forgotten ----
  for (const h of facts.handleAccounts ?? [])
    add({
      kind: 'id_handle_accounts',
      severity: KINDS.id_handle_accounts.severity,
      tier: 'normal',
      subjectType: 'identity',
      subjectId: h.identityId,
      details: { label: h.label, count: h.count },
      factsAt: 0,
    });

  // ---- Blast radius (ADR 0027) ----
  for (const a of facts.accounts) {
    if (a.status !== 'active' || a.tier === 'critical' || !a.blast) continue;
    if (a.blast.reach >= 5 || a.blast.criticalReach >= 1)
      add({
        kind: 'crit_blast_hub',
        severity: KINDS.crit_blast_hub.severity,
        tier: a.tier,
        subjectType: 'account',
        subjectId: a.id,
        details: { count: a.blast.reach, critical: a.blast.criticalReach },
        factsAt: 0,
      });
  }

  // ---- Home network ----
  for (const d of facts.network?.devices ?? []) {
    const base = { tier: 'high' as const, subjectType: 'net_device' as const, subjectId: d.id, factsAt: 0 };
    if (d.trusted !== true)
      add({
        ...base,
        kind: 'net_device_unknown',
        severity: KINDS.net_device_unknown.severity,
        details: { label: d.label },
      });
    if (d.riskyPorts.length)
      add({
        ...base,
        kind: 'net_risky_port',
        severity: KINDS.net_risky_port.severity,
        details: { label: d.label, ports: d.riskyPorts.join(',') },
      });
  }
  for (const a of facts.network?.agentsOffline ?? [])
    add({
      kind: 'net_agent_offline',
      severity: KINDS.net_agent_offline.severity,
      tier: 'high',
      subjectType: 'agent',
      subjectId: a.id,
      details: { label: a.label },
      factsAt: 0,
    });

  for (const r of facts.network?.routers ?? []) {
    const base = {
      tier: 'high' as const,
      subjectType: 'network' as const,
      subjectId: r.networkId,
      factsAt: 0,
    };
    if (r.upnp)
      add({
        ...base,
        kind: 'net_upnp_enabled',
        severity: KINDS.net_upnp_enabled.severity,
        details: { label: r.label },
      });
    if (r.openMappings > 0)
      add({
        ...base,
        kind: 'net_upnp_mapping',
        severity: KINDS.net_upnp_mapping.severity,
        details: { label: r.label, count: r.openMappings },
      });
  }

  // The user confirming they changed the router password clears the default-password heuristic.
  const routerPwState = facts.checklist?.items.find((i) => i.key === 'router_password')?.state;
  for (const w of facts.network?.wifi ?? []) {
    const base = {
      tier: 'high' as const,
      subjectType: 'network' as const,
      subjectId: w.networkId,
      factsAt: 0,
      details: { label: w.label },
    };
    if (w.security === 'open' || w.security === 'wep' || w.security === 'wpa')
      add({
        ...base,
        kind: 'net_wifi_weak',
        severity: w.security === 'wpa' ? 0.6 : KINDS.net_wifi_weak.severity,
        details: { label: w.label, security: w.security },
      });
    if (w.wps === 'yes') add({ ...base, kind: 'net_wps_on', severity: KINDS.net_wps_on.severity });
    if (w.defaultPasswordRisk && routerPwState !== 'done' && routerPwState !== 'na')
      add({
        ...base,
        kind: 'net_router_default_password',
        severity: KINDS.net_router_default_password.severity,
      });
    if (w.iotDevices > 0 && w.guestNetwork !== 'yes')
      add({
        ...base,
        kind: 'net_iot_main_network',
        severity: KINDS.net_iot_main_network.severity,
        details: { label: w.label, count: w.iotDevices },
      });
  }

  for (const o of facts.network?.outside ?? []) {
    const base = {
      tier: 'high' as const,
      subjectType: 'network' as const,
      subjectId: o.networkId,
      factsAt: o.at,
    };
    const risky = o.openPorts.filter((p) => p in RISKY_PORTS);
    if (o.openPorts.length)
      add({
        ...base,
        kind: 'net_exposed_port',
        severity: risky.length ? KINDS.net_exposed_port.severity : 0.6,
        details: { label: o.label, count: o.openPorts.length, ports: o.openPorts.join(',') },
      });
    if (o.adminPorts.length)
      add({
        ...base,
        kind: 'net_router_admin_exposed',
        severity: KINDS.net_router_admin_exposed.severity,
        details: { label: o.label, ports: o.adminPorts.join(',') },
      });
  }

  for (const r of facts.network?.routerSettings ?? []) {
    const base = {
      tier: 'high' as const,
      subjectType: 'network' as const,
      subjectId: r.networkId,
      details: { label: r.label },
    };
    if (r.remoteAdmin === 'yes')
      add({
        ...base,
        kind: 'net_router_remote_admin',
        severity: KINDS.net_router_remote_admin.severity,
        factsAt: 0,
      });
    if (firmwareStale(r, facts.now))
      add({
        ...base,
        kind: 'net_router_firmware_old',
        severity: KINDS.net_router_firmware_old.severity,
        // A newer firmware date reopens nothing by itself; a user resolution older than the date does.
        factsAt: r.firmwareUpdatedAt ?? 0,
      });
  }

  // ---- Owned domains (ADR 0025) ----
  for (const d of facts.domains?.domains ?? []) {
    const c = d.checks;
    // Not checked yet, or not delegated (expiry is 2.7b's job): nothing to say about its records.
    if (!c || !c.resolves) continue;
    const failed = (what: string) => c.errors.some((e) => e === what);
    const base = { tier: 'high' as const, subjectType: 'domain' as const, subjectId: d.id, factsAt: 0 };
    const label = { label: d.name };
    const emit = (kind: FindingKind, details: Record<string, string | number | boolean | null> = {}) =>
      add({ ...base, kind, severity: KINDS[kind].severity, details: { ...label, ...details } });
    if (!failed(`TXT ${d.name}`)) {
      if (c.spf.status === 'missing') emit('dom_spf_missing');
      else if (c.spf.status === 'multiple' || c.spf.status === 'permissive')
        emit('dom_spf_weak', { status: c.spf.status });
    }
    if (!failed(`TXT _dmarc.${d.name}`)) {
      if (c.dmarc.status === 'missing') emit('dom_dmarc_missing');
      else if (c.dmarc.status === 'none' || c.dmarc.status === 'invalid')
        emit('dom_dmarc_weak', { status: c.dmarc.status });
    }
    // Without the user's selectors Hirz can't know DKIM is missing, only that common ones aren't used.
    if (c.mail && c.dkim.userSelectors && c.dkim.found.length === 0) emit('dom_dkim_missing');
    // A published MTA-STS record whose policy file is missing or in mode "none" protects nothing.
    const stsOk = c.mtaSts && c.web?.mtaStsMode !== 'none' && c.web?.mtaStsMode !== 'missing';
    if (c.mail && (!stsOk || !c.tlsRpt)) emit('dom_mail_tls', { mtaSts: stsOk, tlsRpt: c.tlsRpt });
    if (!c.caa && !failed(`CAA ${d.name}`)) emit('dom_caa_missing');
    if (c.dnssec === false) emit('dom_dnssec_off');
    if (c.dangling.length) emit('dom_dangling_cname', { hosts: c.dangling.join(', ') });

    const w = c.web;
    if (!w) continue;
    const exp = w.rdap?.expiresAt ?? null;
    if (exp !== null && exp - facts.now <= 30 * DAY)
      add({
        ...base,
        kind: 'dom_expiring',
        severity: exp - facts.now <= 7 * DAY ? KINDS.dom_expiring.severity : 0.6,
        details: { ...label, expiresAt: exp },
      });
    if (w.rdap?.transferLock === false) emit('dom_transfer_unlocked');
    const bad = w.tls.filter((t) => !t.valid);
    if (bad.length)
      emit('dom_cert_invalid', { hosts: bad.map((t) => t.host).join(', '), error: bad[0]!.error });
    const soonest = Math.min(...w.tls.filter((t) => t.valid && t.validTo !== null).map((t) => t.validTo!));
    if (Number.isFinite(soonest) && soonest - facts.now <= 14 * DAY)
      add({
        ...base,
        kind: 'dom_cert_expiring',
        severity: soonest - facts.now <= 3 * DAY ? 1 : KINDS.dom_cert_expiring.severity,
        details: { ...label, validTo: soonest },
      });
    if (w.tls.some((t) => t.protocol === 'TLSv1' || t.protocol === 'TLSv1.1')) emit('dom_tls_old');
    if (w.hsts === false) emit('dom_hsts_missing');
    if (w.securityTxt === false) emit('dom_securitytxt_missing');
  }

  for (const l of facts.domains?.lookalikes ?? [])
    add({
      kind: 'dom_lookalike',
      severity: KINDS.dom_lookalike.severity,
      tier: 'high',
      subjectType: 'lookalike_hit',
      subjectId: l.id,
      details: { label: l.target, candidate: l.candidate, technique: l.technique },
      factsAt: 0,
    });

  // ---- Checklist ----
  if (facts.checklist?.answered) {
    for (const item of facts.checklist.items) {
      if (!item.applicable || item.state !== 'todo') continue;
      add({
        kind: 'checklist_item',
        severity: Math.round((item.weight / 3) * 1000) / 1000,
        tier: 'normal',
        subjectType: 'checklist_item',
        subjectId: item.key,
        details: {},
        factsAt: 0,
      });
    }
  }
  return [...out.values()].sort((x, y) => findingKey(x).localeCompare(findingKey(y)));
}

/** Pillar caps (ADR 0014). `serviceBreachedTiers`: tiers of accounts with an open service finding. */
export function pillarCaps(
  facts: Facts,
  serviceBreachedTiers: readonly Tier[] = [],
): Partial<Record<Pillar, number>> {
  const accounts = new Map(facts.accounts.map((a) => [a.id, a]));
  let passwords = 0;
  for (const e of facts.entries) {
    const a = e.accountId ? accounts.get(e.accountId) : undefined;
    if (a && a.status !== 'active') continue;
    passwords += TIER_MULTIPLIER[a?.tier ?? 'normal'];
  }
  const active = facts.accounts.filter((a) => a.status === 'active');
  const twofa = active.filter(inTwofaScope).reduce((s, a) => s + TIER_MULTIPLIER[a.tier], 0);
  const critical = active.filter((a) => a.tier === 'critical').length * TIER_MULTIPLIER.critical;
  const identity =
    facts.monitoredIdentities * TIER_MULTIPLIER.high +
    (facts.stealerHits ?? []).filter((h) => h.status !== 'resolved').length * TIER_MULTIPLIER.high +
    serviceBreachedTiers.reduce((s, t) => s + TIER_MULTIPLIER[t], 0);
  const checklist = facts.checklist?.answered
    ? facts.checklist.items
        .filter((i) => i.applicable && i.state !== 'na')
        .reduce((s, i) => s + i.weight / 3, 0)
    : 0;
  const network = facts.network?.networks
    ? (facts.network.networks * 3 +
        facts.network.devices.length +
        (facts.network.routers?.length ?? 0) * 2 +
        (facts.network.wifi?.filter((w) => w.security !== 'unknown').length ?? 0) * 2 +
        (facts.network.routerSettings ?? []).reduce(
          (n, r) => n + Number(r.remoteAdmin !== 'unknown') + Number(firmwareKnown(r)),
          0,
        ) +
        (facts.network.outside?.length ?? 0) * 2) *
      TIER_MULTIPLIER.high
    : 0;
  // Each checked, delegated domain adds capacity to the same pillar (ADR 0025).
  const domains = (facts.domains?.domains ?? [])
    .filter((d) => d.checks?.resolves)
    .reduce((n, d) => n + 4 + (d.checks!.web?.tls.length ? 2 : 0) + (d.checks!.web?.rdap ? 1 : 0), 0);
  return {
    passwords,
    twofa,
    critical,
    identity,
    checklist,
    network: network + domains * TIER_MULTIPLIER.high,
  };
}
