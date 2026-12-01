import { describe, expect, it } from 'vitest';
import { score } from '@hirz/scoring';
import type { SiteSupport } from '@hirz/shared';
import {
  breachSeverity,
  deriveFindings,
  pillarCaps,
  twofaStrength,
  type AccountFact,
  type EntryFact,
  type Facts,
} from './rules.ts';

const NOW = Date.UTC(2026, 10, 29);
const DAY = 86_400_000;
const NO_SITE: SiteSupport = { twofa: null, passkeys: null };
const TWOFA_SITE: SiteSupport = {
  twofa: { methods: ['sms', 'totp'], documentation: null, recovery: null },
  passkeys: null,
};

const account = (over: Partial<AccountFact> = {}): AccountFact => ({
  id: 'acc_a',
  domain: 'example.com',
  tier: 'normal',
  status: 'active',
  methods: [],
  smsFallback: false,
  site: NO_SITE,
  hardening: null,
  siteBreaches: [],
  updatedAt: NOW - DAY,
  ...over,
});
const entry = (over: Partial<EntryFact> = {}): EntryFact => ({
  id: 'ven_1',
  accountId: 'acc_a',
  strength: 4,
  pwnedCount: 0,
  reuseGroup: null,
  urlInsecure: false,
  pwModifiedAt: null,
  importedAt: NOW - 2 * DAY,
  ...over,
});
const facts = (over: Partial<Facts> = {}): Facts => ({
  now: NOW,
  accounts: [],
  entries: [],
  monitoredIdentities: 0,
  breachLinks: [],
  ...over,
});
const kinds = (f: Facts) => deriveFindings(f).map((x) => `${x.kind}:${x.subjectId}`);

describe('password rules', () => {
  it('breached, reused, weak, insecure, stale and changed-since-breach', () => {
    const f = facts({
      accounts: [
        account({ siteBreaches: [{ breachDate: '2025-06-01' }, { breachDate: null }] }),
        account({ id: 'acc_b', domain: 'b.test' }),
      ],
      entries: [
        entry({
          pwnedCount: 3,
          reuseGroup: 'g1',
          strength: 1,
          urlInsecure: true,
          pwModifiedAt: Date.UTC(2023, 0, 1),
        }),
        entry({ id: 'ven_2', accountId: 'acc_b', reuseGroup: 'g1' }),
        entry({ id: 'ven_3', accountId: null, reuseGroup: 'g2' }),
      ],
    });
    expect(kinds(f)).toEqual([
      'pw_breached:acc_a',
      'pw_changed_since_breach:acc_a',
      'pw_insecure_url:acc_a',
      'pw_reused:acc_a',
      'pw_reused:acc_b',
      'pw_stale:acc_a',
      'pw_weak:acc_a',
    ]);
    const reused = deriveFindings(f).find((x) => x.kind === 'pw_reused')!;
    expect(reused.details).toEqual({ count: 2, group: 'g1' });
    expect(reused.factsAt).toBe(NOW - 2 * DAY);
  });

  it('household reuse: one finding per account with the number of other members (ADR 0019)', () => {
    const f = facts({
      accounts: [account()],
      entries: [entry({ householdReuse: 2 }), entry({ id: 'ven_2', accountId: null, householdReuse: 0 })],
    });
    const found = deriveFindings(f).filter((x) => x.kind === 'pw_household_reused');
    expect(found.map((x) => [x.subjectId, x.details])).toEqual([['acc_a', { members: 2 }]]);
    expect(found[0]!.pillar).toBe('passwords');
  });

  it('one finding per account even with several entries; worst wins; entries without account use the entry', () => {
    const f = facts({
      accounts: [account()],
      entries: [
        entry({ strength: 2 }),
        entry({ id: 'ven_2', strength: 0, importedAt: NOW }),
        entry({ id: 'ven_x', accountId: null, strength: 1 }),
      ],
    });
    const weak = deriveFindings(f).filter((x) => x.kind === 'pw_weak');
    expect(weak.map((x) => [x.subjectType, x.subjectId, x.factsAt])).toEqual([
      ['account', 'acc_a', NOW],
      ['entry', 'ven_x', NOW - 2 * DAY],
    ]);
  });

  it('ignores entries of dormant/deleted accounts and unknown strength', () => {
    const f = facts({
      accounts: [account({ status: 'deleted' })],
      entries: [entry({ strength: 0 }), entry({ id: 'v2', accountId: null, strength: null })],
    });
    expect(kinds(f)).toEqual([]);
    expect(pillarCaps(f).passwords).toBe(1);
  });
});

describe('2FA and critical rules', () => {
  it('strength factor: best method, SMS-fallback cap on critical accounts', () => {
    expect(twofaStrength({ methods: [], smsFallback: false, tier: 'normal' })).toBe(0);
    expect(twofaStrength({ methods: ['sms', 'totp'], smsFallback: false, tier: 'normal' })).toBe(0.8);
    expect(twofaStrength({ methods: ['passkey'], smsFallback: true, tier: 'critical' })).toBe(0.6);
    expect(twofaStrength({ methods: ['passkey'], smsFallback: true, tier: 'high' })).toBe(1);
  });

  it('flags missing/weak 2FA only in scope; passkey unused; hardening todo items', () => {
    const f = facts({
      accounts: [
        account({ id: 'none_unknown' }), // dataset doesn't list it, not critical: out of scope
        account({ id: 'none_supported', site: TWOFA_SITE }),
        account({ id: 'sms_only', methods: ['sms'] }),
        account({
          id: 'crit',
          tier: 'critical',
          methods: ['totp'],
          site: { twofa: null, passkeys: { passwordless: true, mfa: true, documentation: null } },
          hardening: [
            { item: 'phishing_resistant', state: 'todo' },
            { item: 'recovery_codes', state: 'done' },
            { item: 'recovery_contact', state: 'na' },
            { item: 'no_sms', state: 'todo' },
          ],
        }),
      ],
    });
    expect(kinds(f)).toEqual([
      'crit_phishing_resistant:crit',
      'crit_sms:crit',
      'passkey_unused:crit',
      'twofa_missing:none_supported',
      'twofa_weak:sms_only',
    ]);
    expect(deriveFindings(f).find((x) => x.kind === 'twofa_weak')!.severity).toBe(0.7);
    expect(pillarCaps(f)).toMatchObject({ twofa: 1 + 1 + 3, critical: 3 });
  });
});

describe('single security key (ADR 0022)', () => {
  const crit = (over: Partial<AccountFact>) =>
    kinds(facts({ accounts: [account({ tier: 'critical', methods: ['hardware_key'], ...over })] })).filter(
      (k) => k.startsWith('crit_single_key'),
    );
  it('flags a critical account with one key and no other way back in', () => {
    expect(crit({ keys: 1 })).toEqual(['crit_single_key:acc_a']);
  });
  it('a second key, stored codes, TOTP or push is a backup; non-critical and keyless accounts are out', () => {
    expect(crit({ keys: 2 })).toEqual([]);
    expect(crit({ keys: 1, codesStored: true })).toEqual([]);
    expect(crit({ keys: 1, methods: ['hardware_key', 'totp'] })).toEqual([]);
    expect(crit({ keys: 1, methods: ['passkey', 'push'] })).toEqual([]);
    expect(crit({ keys: 0 })).toEqual([]);
    expect(crit({ keys: 1, tier: 'high' })).toEqual([]);
    expect(crit({ keys: 1, status: 'dormant' })).toEqual([]);
  });
});

describe('recovery drills (ADR 0022)', () => {
  const drill = (over: Partial<AccountFact>) =>
    kinds(facts({ accounts: [account({ tier: 'critical', ...over })] })).filter((k) =>
      k.startsWith('drill_'),
    );
  it('overdue only after the 14-day grace period; failed until a later drill passes', () => {
    expect(drill({ drill: { dueAt: NOW - 13 * DAY, lastFailedAt: null } })).toEqual([]);
    expect(drill({ drill: { dueAt: NOW - 15 * DAY, lastFailedAt: null } })).toEqual(['drill_overdue:acc_a']);
    expect(drill({ drill: { dueAt: NOW + DAY, lastFailedAt: NOW - DAY } })).toEqual(['drill_failed:acc_a']);
    expect(drill({ drill: { dueAt: null, lastFailedAt: null } })).toEqual([]);
    expect(drill({ tier: 'high', drill: { dueAt: NOW - 99 * DAY, lastFailedAt: NOW } })).toEqual([]);
  });
  it('a failed drill sets factsAt to its completion time', () => {
    const f = deriveFindings(
      facts({ accounts: [account({ tier: 'critical', drill: { dueAt: null, lastFailedAt: NOW - 5 } })] }),
    ).find((x) => x.kind === 'drill_failed')!;
    expect(f.factsAt).toBe(NOW - 5);
  });
});

describe('identity rules', () => {
  it('unresolved breaches with data-class severity; resolved ones drop out', () => {
    expect(breachSeverity({ dataClasses: ['Email addresses'], flags: {} })).toBe(0.2);
    expect(breachSeverity({ dataClasses: ['Email addresses', 'Phone numbers'], flags: {} })).toBe(0.5);
    expect(breachSeverity({ dataClasses: ['Passwords'], flags: {} })).toBe(1);
    expect(breachSeverity({ dataClasses: [], flags: { stealerLog: true } })).toBe(1);
    const f = facts({
      monitoredIdentities: 2,
      breachLinks: [
        { id: 'l1', status: 'open', dataClasses: ['Passwords'], flags: {}, changedAt: 0 },
        { id: 'l2', status: 'acknowledged', dataClasses: ['Physical addresses'], flags: {}, changedAt: 0 },
        { id: 'l3', status: 'resolved', dataClasses: ['Passwords'], flags: {}, changedAt: 0 },
      ],
    });
    expect(deriveFindings(f).map((x) => [x.subjectId, x.severity, x.tier])).toEqual([
      ['l1', 1, 'high'],
      ['l2', 0.4, 'high'],
    ]);
    expect(pillarCaps(f, ['critical']).identity).toBe(2 * 2 + 3);
  });
});

describe('infostealer rule (ADR 0023)', () => {
  it('open and acknowledged hits are findings; resolved ones are not; each adds identity capacity', () => {
    const f = facts({
      stealerHits: [
        { id: 'ish_a', status: 'open', changedAt: NOW - DAY },
        { id: 'ish_b', status: 'acknowledged', changedAt: NOW },
        { id: 'ish_c', status: 'resolved', changedAt: NOW },
      ],
    });
    expect(kinds(f)).toEqual(['infostealer_hit:ish_a', 'infostealer_hit:ish_b']);
    expect(deriveFindings(f)[0]!.factsAt).toBe(NOW - DAY);
    expect(pillarCaps(f).identity).toBe(4);
  });
});

describe('home network rules (ADR 0024)', () => {
  it('unreviewed/untrusted devices, risky ports and offline agents; capacity only with a network', () => {
    const f = facts({
      network: {
        networks: 1,
        devices: [
          { id: 'ndv_a', label: '192.168.1.1', trusted: null, riskyPorts: [] },
          { id: 'ndv_b', label: '192.168.1.2', trusted: true, riskyPorts: [23, 445] },
          { id: 'ndv_c', label: '192.168.1.3', trusted: false, riskyPorts: [] },
          { id: 'ndv_d', label: '192.168.1.4', trusted: true, riskyPorts: [] },
        ],
        agentsOffline: [{ id: 'agt_x', label: 'Pi' }],
      },
    });
    expect(kinds(f)).toEqual([
      'net_agent_offline:agt_x',
      'net_device_unknown:ndv_a',
      'net_device_unknown:ndv_c',
      'net_risky_port:ndv_b',
    ]);
    expect(deriveFindings(f).find((x) => x.kind === 'net_risky_port')!.details).toEqual({
      label: '192.168.1.2',
      ports: '23,445',
    });
    expect(pillarCaps(f).network).toBe((3 + 4) * 2);
    expect(pillarCaps(facts({ network: { networks: 0, devices: [], agentsOffline: [] } })).network).toBe(0);
  });
});

describe('router rules (ADR 0024 amendment 2.6b)', () => {
  it('UPnP on and open mappings are findings on the network; routers add capacity', () => {
    const f = facts({
      network: {
        networks: 1,
        devices: [],
        agentsOffline: [],
        routers: [
          { networkId: 'net_a', label: 'Home', upnp: true, openMappings: 2 },
          { networkId: 'net_b', label: 'Cabin', upnp: false, openMappings: 0 },
        ],
      },
    });
    expect(kinds(f)).toEqual(['net_upnp_enabled:net_a', 'net_upnp_mapping:net_a']);
    expect(deriveFindings(f)[1]!.details).toEqual({ label: 'Home', count: 2 });
    expect(pillarCaps(f).network).toBe((3 + 0 + 4) * 2);
  });
});

describe('Wi-Fi rules (ADR 0024 amendment 2.6c)', () => {
  const w = (o: Partial<NonNullable<NonNullable<Facts['network']>['wifi']>[number]> = {}) => ({
    networkId: 'net_a',
    label: 'Home',
    security: 'wpa2' as const,
    wps: 'no' as const,
    guestNetwork: 'no' as const,
    defaultPasswordRisk: false,
    iotDevices: 0,
    ...o,
  });
  const net = (wifi: ReturnType<typeof w>[], checklist?: Facts['checklist']) =>
    facts({
      network: { networks: 1, devices: [], agentsOffline: [], wifi },
      ...(checklist ? { checklist } : {}),
    });

  it('weak Wi-Fi scales with the protocol; WPS, default password and IoT placement are findings', () => {
    expect(kinds(net([w()]))).toEqual([]);
    const sev = (s: 'open' | 'wep' | 'wpa') => deriveFindings(net([w({ security: s })]))[0]!.severity;
    expect([sev('open'), sev('wep'), sev('wpa')]).toEqual([1, 1, 0.6]);
    expect(kinds(net([w({ wps: 'yes', defaultPasswordRisk: true, iotDevices: 2 })]))).toEqual([
      'net_iot_main_network:net_a',
      'net_router_default_password:net_a',
      'net_wps_on:net_a',
    ]);
    // A guest/IoT network may hold smart devices.
    expect(kinds(net([w({ iotDevices: 2, guestNetwork: 'yes' })]))).toEqual([]);
    expect(deriveFindings(net([w({ iotDevices: 2 })]))[0]!.details).toEqual({ label: 'Home', count: 2 });
  });

  it('the router-password checklist item clears the default-password heuristic', () => {
    const items = (state: 'todo' | 'done' | 'na') => ({
      answered: true,
      items: [{ key: 'router_password', weight: 3, applicable: true, state }],
    });
    const has = (state: 'todo' | 'done' | 'na') =>
      kinds(net([w({ defaultPasswordRisk: true })], items(state))).includes(
        'net_router_default_password:net_a',
      );
    expect([has('todo'), has('done'), has('na')]).toEqual([true, false, false]);
  });

  it('known security adds capacity', () => {
    expect(pillarCaps(net([w(), w({ networkId: 'net_b', security: 'unknown' })])).network).toBe((3 + 2) * 2);
  });
});

describe('router settings rules (ADR 0024 amendment 2.6d)', () => {
  const NOW = Date.UTC(2026, 11, 1);
  const r = (o: Record<string, unknown> = {}) => ({
    networkId: 'net_a',
    label: 'Home',
    remoteAdmin: 'unknown' as const,
    autoUpdate: 'unknown' as const,
    firmwareUpdatedAt: null as number | null,
    ...o,
  });
  const f = (s: ReturnType<typeof r>) =>
    facts({ now: NOW, network: { networks: 1, devices: [], agentsOffline: [], routerSettings: [s] } });
  it('remote admin and stale firmware without auto-update are findings; unknown is nothing', () => {
    expect(kinds(f(r()))).toEqual([]);
    expect(pillarCaps(f(r())).network).toBe(3 * 2);
    expect(kinds(f(r({ remoteAdmin: 'yes' })))).toEqual(['net_router_remote_admin:net_a']);
    const old = NOW - 400 * 86_400_000;
    expect(kinds(f(r({ firmwareUpdatedAt: old })))).toEqual(['net_router_firmware_old:net_a']);
    expect(kinds(f(r({ firmwareUpdatedAt: old, autoUpdate: 'yes' })))).toEqual([]);
    expect(kinds(f(r({ firmwareUpdatedAt: NOW - 100 * 86_400_000 })))).toEqual([]);
    expect(pillarCaps(f(r({ remoteAdmin: 'no', autoUpdate: 'yes' }))).network).toBe((3 + 2) * 2);
  });
});

describe('domain rules (ADR 0025)', () => {
  const checks = (o: Record<string, unknown> = {}) => ({
    at: 1,
    resolves: true,
    mail: false,
    spf: { status: 'ok' as const, record: null },
    dmarc: { status: 'reject' as const, record: null },
    dkim: { found: [], checked: [], userSelectors: false },
    mtaSts: false,
    tlsRpt: false,
    caa: true,
    dnssec: true,
    dangling: [],
    errors: [],
    ...o,
  });
  const f = (c: ReturnType<typeof checks> | null) =>
    facts({ domains: { domains: [{ id: 'dom_a', name: 'example.org', checks: c }] } });
  it('no findings before a check, for undelegated domains, or for unknown lookups; capacity per checked domain', () => {
    expect(kinds(f(null))).toEqual([]);
    expect(pillarCaps(f(null)).network).toBe(0);
    expect(kinds(f(checks({ resolves: false, spf: { status: 'missing', record: null } })))).toEqual([]);
    expect(kinds(f(checks()))).toEqual([]);
    expect(pillarCaps(f(checks())).network).toBe(4 * 2);
    expect(
      kinds(f(checks({ spf: { status: 'missing', record: null }, errors: ['TXT example.org'] }))),
    ).toEqual([]);
    // No mail: MTA-STS/TLS-RPT and DKIM don't apply.
    expect(kinds(f(checks({ dkim: { found: [], checked: ['s1'], userSelectors: true } })))).toEqual([]);
    expect(kinds(f(checks({ mail: true })))).toEqual(['dom_mail_tls:dom_a']);
  });
});

describe('checklist rule', () => {
  const items = [
    { key: 'a', weight: 3, applicable: true, state: 'todo' as const },
    { key: 'b', weight: 2, applicable: true, state: 'done' as const },
    { key: 'c', weight: 1, applicable: true, state: 'na' as const },
    { key: 'd', weight: 3, applicable: false, state: 'todo' as const },
  ];
  it('flags applicable todo items only once the checklist has answers', () => {
    expect(kinds(facts({ checklist: { answered: false, items } }))).toEqual([]);
    expect(pillarCaps(facts({ checklist: { answered: false, items } })).checklist).toBe(0);
    const f = facts({ checklist: { answered: true, items } });
    expect(deriveFindings(f).map((x) => [x.kind, x.subjectId, x.severity])).toEqual([
      ['checklist_item', 'a', 1],
    ]);
    expect(pillarCaps(f).checklist).toBeCloseTo(5 / 3);
  });
});

describe('golden scenario', () => {
  it('produces stable findings, caps and score', async () => {
    const f = facts({
      monitoredIdentities: 1,
      accounts: [
        account({
          id: 'acc_mail',
          domain: 'gmail.com',
          tier: 'critical',
          methods: ['sms', 'totp'],
          smsFallback: true,
          site: {
            twofa: { methods: ['sms', 'totp', 'u2f'], documentation: null, recovery: null },
            passkeys: { passwordless: true, mfa: true, documentation: null },
          },
          hardening: [
            { item: 'phishing_resistant', state: 'todo' },
            { item: 'recovery_codes', state: 'todo' },
            { item: 'recovery_contact', state: 'done' },
            { item: 'no_sms', state: 'todo' },
          ],
        }),
        account({ id: 'acc_shop', domain: 'shop.test', site: TWOFA_SITE }),
        account({ id: 'acc_bank', domain: 'bank.test', tier: 'high', methods: ['totp'], site: TWOFA_SITE }),
      ],
      entries: [
        entry({ id: 'v1', accountId: 'acc_mail', reuseGroup: 'g', strength: 3 }),
        entry({ id: 'v2', accountId: 'acc_shop', reuseGroup: 'g', strength: 1, pwnedCount: 12 }),
        entry({ id: 'v3', accountId: 'acc_bank' }),
      ],
      breachLinks: [
        { id: 'l1', status: 'open', dataClasses: ['Email addresses', 'Passwords'], flags: {}, changedAt: 0 },
      ],
    });
    const findings = deriveFindings(f);
    const caps = pillarCaps(f);
    const result = score({
      findings: findings.map((x) => ({
        id: `${x.kind}:${x.subjectId}`,
        kind: x.kind,
        severity: x.severity,
        tier: x.tier,
      })),
      caps,
      profile: 'everyday',
    });
    await expect(
      JSON.stringify(
        { findings: findings.map((x) => [x.kind, x.subjectId, x.severity, x.tier]), caps, result },
        null,
        1,
      ) + '\n',
    ).toMatchFileSnapshot('./__golden__/scenario.json');
  });
});
