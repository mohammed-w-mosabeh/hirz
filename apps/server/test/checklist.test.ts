import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHECKLIST_SECTIONS,
  THREAT_PROFILES,
  type Checklist,
  type FindingList,
  type Score,
} from '@hirz/shared';
import { autoChecks } from '../src/checklist/auto.ts';
import { loadChecklist } from '../src/checklist/catalog.ts';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Checklist and threat profiles (ADR 0015). */

describe('catalog and auto-checks (pure)', () => {
  it('loads the bundled checklist with defaults from priority', () => {
    const items = loadChecklist();
    expect(items.length).toBeGreaterThanOrEqual(40);
    const pm = items.find((i) => i.key === 'password_manager')!;
    expect(pm).toMatchObject({ priority: 'essential', weight: 3, auto: 'vault_imported' });
    expect(pm.profiles).toEqual(['everyday', 'elevated', 'high_risk']);
    expect(items.find((i) => i.priority === 'advanced')!.profiles).toEqual(['high_risk']);
  });

  it('every item, section and profile has English and Arabic text (PLAN §18.7)', () => {
    for (const lang of ['en', 'ar']) {
      const cat = JSON.parse(
        readFileSync(new URL(`../../../packages/i18n/src/locales/${lang}.json`, import.meta.url), 'utf8'),
      );
      for (const i of loadChecklist()) {
        expect(cat.checklist.items[i.key]?.title, `${lang} ${i.key}`).toBeTruthy();
        expect(cat.checklist.items[i.key]?.details, `${lang} ${i.key}`).toBeTruthy();
      }
      for (const s of CHECKLIST_SECTIONS) expect(cat.checklist.section[s], `${lang} ${s}`).toBeTruthy();
      for (const p of THREAT_PROFILES) expect(cat.profiles[p]?.name, `${lang} ${p}`).toBeTruthy();
    }
  });

  it('rejects malformed checklist files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hirz-chk-'));
    const bad = (body: string) => {
      const p = join(dir, `${Math.random()}.yaml`);
      writeFileSync(p, body);
      return () => loadChecklist(p);
    };
    expect(bad('sections: [authentication]\nitems: []\n')).toThrow();
    expect(
      bad(
        'sections: [authentication]\nitems:\n  - {key: a1, section: email, priority: essential, effortMinutes: 5}\n',
      ),
    ).toThrow(/section not listed/);
    expect(
      bad(
        'sections: [email]\nitems:\n  - {key: a1, section: email, priority: essential, effortMinutes: 5}\n  - {key: a1, section: email, priority: optional, effortMinutes: 5}\n',
      ),
    ).toThrow(/duplicate/);
    expect(
      bad(
        'sections: [email]\nitems:\n  - {key: a1, section: email, priority: essential, effortMinutes: 5, auto: nope}\n',
      ),
    ).toThrow();
  });

  it('auto-checks need evidence, never vacuous truth', () => {
    const none = autoChecks({
      imports: 0,
      reuseGroups: [],
      criticalAccounts: [],
      monitoredEmails: 0,
      phoneIds: [],
      carrierLocked: new Set(),
    });
    expect(Object.values(none).every((v) => v === false)).toBe(true);
    const some = autoChecks({
      imports: 1,
      reuseGroups: ['a', 'b', null, null],
      criticalAccounts: [{ methods: ['passkey'], codesStored: true }],
      monitoredEmails: 1,
      phoneIds: ['p1'],
      carrierLocked: new Set(['p1']),
      network: {
        wifi: [
          { security: 'wpa3', wps: 'no', guestNetwork: 'no' },
          { security: 'unknown', wps: 'no', guestNetwork: 'yes' },
        ],
        routers: [{ upnp: false }],
        routerSettings: [
          { autoUpdate: 'yes', firmwareUpdatedAt: null },
          { autoUpdate: 'unknown', firmwareUpdatedAt: null },
        ],
      },
      devices: [
        {
          kind: 'phone',
          posture: { screen_lock: 'yes', auto_updates: 'yes', os_supported: 'yes', sim_pin: 'yes' },
        },
        {
          kind: 'laptop',
          posture: {
            auto_updates: 'yes',
            os_supported: 'yes',
            disk_encryption: 'yes',
            backup: 'yes',
            firewall: 'yes',
            standard_user: 'yes',
          },
        },
      ],
    });
    expect(Object.values(some).every((v) => v === true)).toBe(true);
    const now = Date.UTC(2026, 11, 1);
    const upd = (firmwareUpdatedAt: number) =>
      autoChecks({
        imports: 0,
        reuseGroups: [],
        criticalAccounts: [],
        monitoredEmails: 0,
        phoneIds: [],
        carrierLocked: new Set(),
        now,
        network: { wifi: [], routers: [], routerSettings: [{ autoUpdate: 'no', firmwareUpdatedAt }] },
      }).router_updates;
    expect([upd(now - 30 * 86_400_000), upd(now - 300 * 86_400_000)]).toEqual([true, false]);
    // Network checks: unknown security alone proves nothing; one weak network or UPnP on is enough to fail.
    const net = (
      wifi: { security: string; wps: string; guestNetwork: string }[],
      routers = [{ upnp: false }],
    ) =>
      autoChecks({
        imports: 0,
        reuseGroups: [],
        criticalAccounts: [],
        monitoredEmails: 0,
        phoneIds: [],
        carrierLocked: new Set(),
        network: { wifi, routers },
      });
    expect(net([{ security: 'unknown', wps: 'unknown', guestNetwork: 'unknown' }])).toMatchObject({
      wifi_strong: false,
      wps_upnp_off: false,
      guest_network: false,
    });
    expect(
      net([
        { security: 'wpa2', wps: 'no', guestNetwork: 'no' },
        { security: 'wep', wps: 'no', guestNetwork: 'no' },
      ]).wifi_strong,
    ).toBe(false);
    expect(net([{ security: 'wpa2', wps: 'no', guestNetwork: 'no' }], [{ upnp: true }]).wps_upnp_off).toBe(
      false,
    );
    expect(net([{ security: 'wpa2', wps: 'no', guestNetwork: 'no' }], []).wps_upnp_off).toBe(false);
    expect(
      autoChecks({
        imports: 1,
        reuseGroups: ['a', 'a'],
        criticalAccounts: [{ methods: ['sms'], codesStored: false }],
        monitoredEmails: 0,
        phoneIds: ['p1', 'p2'],
        carrierLocked: new Set(['p1']),
      }),
    ).toMatchObject({
      unique_passwords: false,
      twofa_critical: true,
      phishing_resistant_critical: false,
      carrier_lock: false,
    });
  });
});

describe('checklist API', () => {
  let h: Harness;
  let c: Client;
  beforeEach(async () => {
    h = await makeHarness();
    c = (await completeSetup(h)).c;
  });
  afterEach(async () => h.close());

  const get = async () => (await c.get('/api/v1/checklist')).json() as Checklist;
  const pillar = async () =>
    ((await c.get('/api/v1/score')).json() as Score).pillars.find((p) => p.pillar === 'checklist')!;
  const findings = async () => ((await c.get('/api/v1/findings')).json() as FindingList).findings;

  it('applies items by profile; the pillar has data only after an answer', async () => {
    const list = await get();
    expect(list.profile).toBe('everyday');
    expect(list.items.filter((i) => i.applicable).every((i) => i.priority === 'essential')).toBe(true);
    expect((await pillar()).score).toBeNull();
    expect((await findings()).some((f) => f.kind === 'checklist_item')).toBe(false);

    const after = (
      await c.req('PUT', '/api/v1/checklist/router_password', { state: 'done' })
    ).json() as Checklist;
    expect(after.items.find((i) => i.key === 'router_password')!.state).toBe('done');
    expect(after.progress.done).toBe(1);
    const p = await pillar();
    expect(p.score).toBeGreaterThan(0);
    expect(p.score).toBeLessThan(100);
    const todo = (await findings()).filter((f) => f.kind === 'checklist_item');
    expect(todo.length).toBe(after.progress.applicable - 1);
    expect(todo.every((f) => f.pillar === 'checklist' && f.subject.type === 'checklist_item')).toBe(true);
  });

  it('switching to High-risk adds advanced items and reweights pillars', async () => {
    await c.req('PUT', '/api/v1/checklist/router_password', { state: 'done' });
    const every = await get();
    const weightBefore = (await pillar()).weight;
    expect((await c.patch('/api/v1/me', { threatProfile: 'high_risk' })).statusCode).toBe(200);
    const high = await get();
    expect(high.profile).toBe('high_risk');
    expect(high.progress.applicable).toBeGreaterThan(every.progress.applicable);
    expect(high.items.find((i) => i.priority === 'advanced')!.applicable).toBe(true);
    expect(((await c.get('/api/v1/score')).json() as Score).profile).toBe('high_risk');
    expect((await pillar()).weight).not.toBe(weightBefore);
  });

  it('finding actions mirror checklist answers; auto-detected items stay done', async () => {
    await c.req('PUT', '/api/v1/checklist/router_password', { state: 'done' });
    const f = (await findings()).find((x) => x.kind === 'checklist_item' && x.subject.id === 'backups')!;
    await c.patch(`/api/v1/findings/${f.id}`, { action: 'resolve' });
    expect((await get()).items.find((i) => i.key === 'backups')!.state).toBe('done');
    const g = (await findings()).find((x) => x.kind === 'checklist_item' && x.subject.id === 'firewall');
    expect(g).toBeUndefined(); // optional: not applicable to Everyday
    const os = (await findings()).find((x) => x.kind === 'checklist_item' && x.subject.id === 'os_updates')!;
    await c.patch(`/api/v1/findings/${os.id}`, { action: 'ignore' });
    expect((await get()).items.find((i) => i.key === 'os_updates')!.state).toBe('na');

    // Monitoring an email auto-ticks "breach alerts"; un-ticking it is refused.
    await c.post('/api/v1/identities', { type: 'email', value: 'me@example.test' });
    const item = (await get()).items.find((i) => i.key === 'breach_alerts')!;
    expect(item).toMatchObject({ state: 'done', autoDone: true });
    expect((await c.req('PUT', '/api/v1/checklist/breach_alerts', { state: 'todo' })).json().code).toBe(
      'conflict',
    );
  });

  it('validates keys and states', async () => {
    expect((await c.req('PUT', '/api/v1/checklist/not_a_real_item', { state: 'done' })).json().code).toBe(
      'not_found',
    );
    expect((await c.req('PUT', '/api/v1/checklist/backups', { state: 'maybe' })).json().code).toBe(
      'validation',
    );
    expect((await c.req('PUT', '/api/v1/checklist/Bad-Key', { state: 'done' })).json().code).toBe(
      'validation',
    );
  });
});
