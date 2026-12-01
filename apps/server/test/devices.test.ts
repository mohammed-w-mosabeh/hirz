import { afterEach, describe, expect, it } from 'vitest';
import { deriveFindings, type DeviceFact, type Facts } from '@hirz/findings';
import type { Checklist, DeviceList, FindingList } from '@hirz/shared';
import { purgeUserData } from '../src/data/purge.ts';
import { exportUser } from '../src/data/export.ts';
import { addUser, completeSetup, makeHarness, type Harness } from './harness.ts';

/** Devices with guided checks (ADR 0030). */

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);
const base: Facts = { now: NOW, accounts: [], entries: [], monitoredIdentities: 0, breachLinks: [] };
const dev = (o: Partial<DeviceFact>): DeviceFact => ({
  id: 'd1',
  name: 'Phone',
  kind: 'phone',
  posture: {},
  reviewedAt: NOW,
  updatedAt: NOW,
  ...o,
});

describe('device findings (pure)', () => {
  it('a "no" on an applicable check is a finding; unknown and inapplicable answers are not', () => {
    const f = deriveFindings({
      ...base,
      devices: [
        dev({
          posture: {
            screen_lock: 'no',
            sim_pin: 'no',
            backup: 'unknown',
            firewall: 'no',
            auto_updates: 'yes',
          },
        }),
      ],
    });
    expect(f.map((x) => x.kind).sort()).toEqual(['dev_no_screen_lock', 'dev_no_sim_pin']);
    expect(f[0]).toMatchObject({
      pillar: 'devices',
      subjectType: 'device',
      subjectId: 'd1',
      details: { label: 'Phone' },
    });
  });
  it('review is due when never done or older than 180 days', () => {
    const kinds = (reviewedAt: number | null) =>
      deriveFindings({ ...base, devices: [dev({ reviewedAt })] }).map((x) => x.kind);
    expect(kinds(null)).toEqual(['dev_review_due']);
    expect(kinds(NOW - 179 * DAY)).toEqual([]);
    expect(kinds(NOW - 181 * DAY)).toEqual(['dev_review_due']);
  });
});

describe('devices API', () => {
  let h: Harness;
  afterEach(async () => h.close());

  it('add, answer the guided checks, findings and checklist follow, isolation, export, purge', async () => {
    h = await makeHarness();
    const { c, userId } = await completeSetup(h);
    const list = async (cl = c) => ((await cl.get('/api/v1/devices')).json() as DeviceList).devices;
    const open = async () =>
      ((await c.get('/api/v1/findings')).json() as FindingList).findings
        .filter((f) => f.status === 'open' && f.pillar === 'devices')
        .map((f) => f.kind)
        .sort();

    const res = await c.post('/api/v1/devices', { name: 'My phone', kind: 'phone', os: 'android' });
    expect(res.statusCode).toBe(200);
    const phone = (res.json() as DeviceList).devices[0]!;
    expect(phone).toMatchObject({ source: 'manual', reviewedAt: null, reviewDue: true });
    expect(phone.checks.map((x) => x.check)).toEqual([
      'os_supported',
      'auto_updates',
      'screen_lock',
      'official_apps',
      'find_my',
      'backup',
      'sim_pin',
    ]);
    expect(phone.checks.every((x) => x.answer === 'unknown')).toBe(true);
    expect(await open()).toEqual(['dev_review_due']);

    // Answers for checks that don't apply to a phone are dropped.
    const patch = await c.req('PATCH', `/api/v1/devices/${phone.id}`, {
      posture: { screen_lock: 'no', sim_pin: 'no', firewall: 'no', auto_updates: 'yes', os_supported: 'yes' },
      reviewed: true,
    });
    expect(patch.statusCode).toBe(200);
    const after = (await list())[0]!;
    expect(after.reviewDue).toBe(false);
    expect(after.checks.find((x) => x.check === 'screen_lock')?.answer).toBe('no');
    expect(await h.ctx.h.db.select().from(h.ctx.h.t.endpoints)).toMatchObject([
      { posture: { screen_lock: 'no', sim_pin: 'no', auto_updates: 'yes', os_supported: 'yes' } },
    ]);
    expect(await open()).toEqual(['dev_no_screen_lock', 'dev_no_sim_pin']);

    // Fixing it closes the findings and ticks the checklist items.
    await c.req('PATCH', `/api/v1/devices/${phone.id}`, { posture: { screen_lock: 'yes', sim_pin: 'yes' } });
    expect(await open()).toEqual([]);
    const items = ((await c.get('/api/v1/checklist')).json() as Checklist).items;
    const item = (k: string) => items.find((i) => i.key === k)!;
    expect(item('phone_lock')).toMatchObject({ state: 'done', autoDone: true });
    expect(item('phone_updates')).toMatchObject({ autoDone: true });
    expect(item('sim_pin')).toMatchObject({ autoDone: true });
    expect(item('disk_encryption').autoDone).toBe(false); // no computer yet

    // Validation and limits.
    expect((await c.post('/api/v1/devices', { name: 'x', kind: 'car', os: 'android' })).statusCode).toBe(400);
    expect(
      (await c.req('PATCH', `/api/v1/devices/${phone.id}`, { posture: { screen_lock: 'maybe' } })).statusCode,
    ).toBe(400);
    expect(
      (await c.req('PATCH', `/api/v1/devices/${phone.id}`, { posture: { teleport: 'yes' } })).statusCode,
    ).toBe(400);
    expect((await c.req('PATCH', `/api/v1/devices/${phone.id}`, { agentId: 'a' })).statusCode).toBe(400);

    // Another user can't see or touch it.
    const other = await addUser(h);
    expect(await list(other.c)).toEqual([]);
    expect((await other.c.req('PATCH', `/api/v1/devices/${phone.id}`, { name: 'mine' })).statusCode).toBe(
      404,
    );
    expect((await other.c.req('DELETE', `/api/v1/devices/${phone.id}`)).statusCode).toBe(404);

    const user = (await h.ctx.users.byId(userId))!;
    expect((await exportUser(h.ctx, user)).devices).toMatchObject([{ name: 'My phone', kind: 'phone' }]);

    await c.post('/api/v1/devices', { name: 'Laptop', kind: 'laptop', os: 'macos', osVersion: '15.2' });
    const laptop = (await list()).find((d) => d.kind === 'laptop')!;
    expect((await c.req('DELETE', `/api/v1/devices/${laptop.id}`)).statusCode).toBe(204);
    expect((await list()).map((d) => d.name)).toEqual(['My phone']);

    await purgeUserData(h.ctx.h, userId);
    expect(await list()).toEqual([]);
  });
});

describe('agent check-in (amendment 30b)', () => {
  let h: Harness;
  afterEach(async () => h.close());

  it('code → token → posture reports update agent-readable checks only; revoke stops it', async () => {
    h = await makeHarness();
    const { c } = await completeSetup(h);
    const agent = (token?: string) => ({
      post: (url: string, body: unknown) =>
        h.app.inject({
          method: 'POST',
          url,
          payload: body as object,
          headers: token ? { authorization: `Bearer ${token}` } : {},
        }),
    });
    const devices = async () => ((await c.get('/api/v1/devices')).json() as DeviceList).devices;
    await c.post('/api/v1/devices', { name: 'Phone', kind: 'phone', os: 'ios' });
    await c.post('/api/v1/devices', { name: 'Laptop', kind: 'laptop', os: 'linux' });
    const [phone, laptop] = await devices();

    // Phones don't check in.
    expect((await c.post(`/api/v1/devices/${phone!.id}/checkin-code`)).statusCode).toBe(400);

    // The user's own answer for a check the agent can't read survives check-ins.
    await c.req('PATCH', `/api/v1/devices/${laptop!.id}`, {
      posture: { backup: 'yes', firewall: 'no' },
      reviewed: true,
    });
    const codeRes = await c.post(`/api/v1/devices/${laptop!.id}/checkin-code`);
    expect(codeRes.statusCode).toBe(200);
    const { code } = codeRes.json() as { code: string };
    expect(code).toMatch(/^hirz_pst_enroll_[A-Za-z0-9_-]{43}$/);
    expect((await devices())[1]!.checkin).toMatchObject({ enrolled: false, codePending: true });

    const enroll = await agent().post('/api/agent/v1/posture/enroll', {
      code,
      version: '0.2.0',
      platform: 'linux/amd64',
    });
    expect(enroll.statusCode).toBe(200);
    const { token, deviceId } = enroll.json() as { token: string; deviceId: string };
    expect(deviceId).toBe(laptop!.id);
    expect(token).toMatch(/^hirz_pst_[A-Za-z0-9_-]{43}$/);
    // One-time code.
    expect(
      (await agent().post('/api/agent/v1/posture/enroll', { code, version: '1', platform: 'x' })).statusCode,
    ).toBe(401);
    // Only hashes are stored.
    const [row] = (await h.ctx.h.db.select().from(h.ctx.h.t.endpoints)).filter((r) => r.id === laptop!.id);
    expect(JSON.stringify(row)).not.toContain(token);

    const report = {
      version: '0.2.0',
      os: 'linux',
      osVersion: 'debian 13',
      checks: { firewall: 'yes', disk_encryption: 'no', screen_lock: 'unknown', standard_user: 'no' },
      pendingUpdates: 3,
    };
    expect((await agent(token).post('/api/agent/v1/posture', report)).statusCode).toBe(204);
    const d = (await devices())[1]!;
    expect(d).toMatchObject({ source: 'agent', osVersion: 'debian 13' });
    expect(d.checkin).toMatchObject({ enrolled: true, agentVersion: '0.2.0', pendingUpdates: 3 });
    expect(d.checkin.agentChecks.sort()).toEqual(['disk_encryption', 'firewall', 'standard_user']);
    const answer = (k: string) => d.checks.find((x) => x.check === k)?.answer;
    expect([answer('firewall'), answer('disk_encryption'), answer('backup'), answer('screen_lock')]).toEqual([
      'yes',
      'no',
      'yes',
      'unknown',
    ]);
    const kinds = ((await c.get('/api/v1/findings')).json() as FindingList).findings
      .filter((f) => f.status === 'open' && f.subject.id === laptop!.id)
      .map((f) => f.kind)
      .sort();
    expect(kinds).toEqual(['dev_admin_user', 'dev_unencrypted']);

    // Strict report schema; agent and CLI tokens and sessions are refused.
    expect(
      (await agent(token).post('/api/agent/v1/posture', { ...report, checks: { backup: 'no' } })).statusCode,
    ).toBe(400);
    expect((await agent(token).post('/api/agent/v1/posture', { ...report, name: 'x' })).statusCode).toBe(400);
    expect((await agent(`hirz_agt_${'a'.repeat(43)}`).post('/api/agent/v1/posture', report)).statusCode).toBe(
      401,
    );
    expect((await c.post('/api/agent/v1/posture', report)).statusCode).toBe(401);
    // The check-in token opens nothing else.
    expect(
      (
        await h.app.inject({
          method: 'GET',
          url: '/api/v1/devices',
          headers: { authorization: `Bearer ${token}` },
        })
      ).statusCode,
    ).toBe(401);

    expect((await c.req('DELETE', `/api/v1/devices/${laptop!.id}/checkin`)).statusCode).toBe(204);
    expect((await agent(token).post('/api/agent/v1/posture', report)).statusCode).toBe(401);
    expect((await devices())[1]).toMatchObject({
      source: 'manual',
      checkin: { enrolled: false, agentChecks: [] },
    });
  });
});
