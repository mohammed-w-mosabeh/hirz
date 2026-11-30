import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliDeviceList, CliEnrolled, CliMe } from '@hirz/shared';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** CLI devices and device-token auth (ADR 0020). */

const WRAP = { kind: 'passphrase', credentialId: null, salt: 'A'.repeat(22), wrapped: 'B'.repeat(80) };
const DEVICE_WRAP = 'D'.repeat(80);
let h: Harness;
let c: Client;
let userId: string;

beforeEach(async () => {
  h = await makeHarness();
  ({ c, userId } = await completeSetup(h));
  await c.post('/api/v1/me/client-secret/wraps', WRAP);
});
afterEach(async () => h.close());

const sql = () => h.ctx.h.sqlite!.client;
async function createDevice(body: object = { name: 'Laptop', wrapped: DEVICE_WRAP }) {
  const res = await c.post('/api/v1/cli/devices', body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { device: { id: string }; enrollToken: string };
}
async function enrolled(body?: object) {
  const d = await createDevice(body);
  const res = await h.client().post('/api/v1/cli/enroll', { enrollToken: d.enrollToken });
  expect(res.statusCode, res.body).toBe(200);
  return { ...(res.json() as CliEnrolled), enrollToken: d.enrollToken };
}
/** A bare client (no cookies) that sends the device token. */
const asDevice = (token: string, method: string, url: string, body?: unknown) =>
  h.app.inject({
    method: method as 'GET',
    url,
    headers: { authorization: `Bearer ${token}`, origin: 'http://localhost:8080' },
    ...(body !== undefined ? { payload: body as object } : {}),
  });

describe('enrolment', () => {
  it('needs re-auth; tokens are single-use, expire, and are stored only as hashes', async () => {
    sql().prepare('UPDATE sessions SET reauth_at = NULL').run();
    expect((await c.post('/api/v1/cli/devices', { name: 'Laptop' })).json().code).toBe('reauth_required');
    sql().prepare('UPDATE sessions SET reauth_at = ?').run(Date.now());

    const e = await enrolled();
    expect(e.token).toMatch(/^hirz_dev_[A-Za-z0-9_-]{43}$/);
    expect(e.userId).toBe(userId);
    const dump = JSON.stringify(sql().prepare('SELECT * FROM cli_devices').all());
    expect(dump).not.toContain(e.token);
    expect(dump).not.toContain(e.enrollToken);
    // Used once.
    expect((await h.client().post('/api/v1/cli/enroll', { enrollToken: e.enrollToken })).json().code).toBe(
      'invalid_credentials',
    );
    // Expired.
    const d = await createDevice({ name: 'Old' });
    sql().prepare('UPDATE cli_devices SET enroll_expires_at = 1 WHERE id = ?').run(d.device.id);
    expect((await h.client().post('/api/v1/cli/enroll', { enrollToken: d.enrollToken })).json().code).toBe(
      'invalid_credentials',
    );
    const list = (await c.get('/api/v1/cli/devices')).json() as CliDeviceList;
    expect(list.devices.map((x) => [x.name, x.enrolled, x.hasKey])).toEqual([
      ['Laptop', true, true],
      ['Old', false, false],
    ]);
  });

  it('a device wrap needs an existing Client Secret', async () => {
    await c.post('/api/v1/me/client-secret/reset', { confirm: true });
    expect((await c.post('/api/v1/cli/devices', { name: 'X', wrapped: DEVICE_WRAP })).json().code).toBe(
      'conflict',
    );
  });
});

describe('device token auth', () => {
  it('works on CLI routes only; never counts as re-authenticated', async () => {
    const { token, deviceId } = await enrolled();
    const me = (await asDevice(token, 'GET', '/api/v1/cli/me')).json() as CliMe;
    expect(me).toMatchObject({ userId, deviceId, handle: 'admin', household: null });
    // Passphrase + this device's wrap only.
    expect(me.wraps.map((w) => w.kind).sort()).toEqual(['device', 'passphrase']);
    expect((await asDevice(token, 'GET', '/api/v1/score')).statusCode).toBe(200);
    for (const [m, u] of [
      ['GET', '/api/v1/findings'],
      ['GET', '/api/v1/accounts'],
      ['GET', '/api/v1/me'],
      ['GET', '/api/v1/me/export'],
      ['GET', '/api/v1/me/client-secret'],
      ['GET', '/api/v1/admin/audit'],
    ] as const)
      expect((await asDevice(token, m, u)).json().code, `${m} ${u}`).toBe('unauthenticated');
    // Cookie sessions can't use the CLI endpoint.
    expect((await c.get('/api/v1/cli/me')).json().code).toBe('forbidden');
    expect((await asDevice('hirz_dev_nope', 'GET', '/api/v1/cli/me')).json().code).toBe('unauthenticated');
    expect((await asDevice(`${token}x`, 'GET', '/api/v1/cli/me')).json().code).toBe('unauthenticated');
  });

  it('imports via a device are recorded as cli and need no CSRF token', async () => {
    const { token } = await enrolled();
    const res = await asDevice(token, 'POST', '/api/v1/imports', {
      sourceType: 'bitwarden',
      via: 'web',
      skipped: 0,
      entries: [],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().via).toBe('cli');
  });

  it('revoking deletes the token and the device wrap; device wraps never count as the last web method', async () => {
    const { token, deviceId } = await enrolled();
    const wraps = (await c.get('/api/v1/me/client-secret')).json().wraps as { id: string; kind: string }[];
    const pass = wraps.find((w) => w.kind === 'passphrase')!;
    expect((await c.req('DELETE', `/api/v1/me/client-secret/wraps/${pass.id}`)).json().code).toBe('conflict');
    expect((await c.req('DELETE', `/api/v1/cli/devices/${deviceId}`)).statusCode).toBe(204);
    expect((await asDevice(token, 'GET', '/api/v1/cli/me')).json().code).toBe('unauthenticated');
    const left = (await c.get('/api/v1/me/client-secret')).json().wraps as { kind: string }[];
    expect(left.map((w) => w.kind)).toEqual(['passphrase']);
  });

  it('the token never reaches the logs', async () => {
    const { token } = await enrolled();
    await asDevice(token, 'GET', '/api/v1/cli/me');
    expect(h.logs.join('')).not.toContain(token.slice('hirz_dev_'.length));
  });

  it('Origin: CLI requests may omit it; cookies or a wrong Origin still need the real one', async () => {
    const { token } = await enrolled();
    const body = { sourceType: 'bitwarden', via: 'cli', skipped: 0, entries: [] };
    const inject = (headers: Record<string, string>) =>
      h.app.inject({ method: 'POST', url: '/api/v1/imports', headers, payload: body });
    expect((await inject({ authorization: `Bearer ${token}` })).statusCode).toBe(200);
    expect(
      (await inject({ authorization: `Bearer ${token}`, origin: 'https://evil.example' })).json().code,
    ).toBe('origin_invalid');
    expect((await inject({ authorization: `Bearer ${token}`, cookie: 'hirz_sid=x' })).json().code).toBe(
      'origin_invalid',
    );
    // A cookie session without Origin is still refused.
    const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    expect((await inject({ cookie, 'x-csrf-token': c.csrf! })).json().code).toBe('origin_invalid');
    // Enrolment works without Origin; other public POSTs don't.
    const d = await createDevice({ name: 'NoOrigin' });
    expect(
      (
        await h.app.inject({
          method: 'POST',
          url: '/api/v1/cli/enroll',
          payload: { enrollToken: d.enrollToken },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await h.app.inject({ method: 'POST', url: '/api/v1/auth/password/login', payload: {} })).json().code,
    ).toBe('origin_invalid');
  });
});
