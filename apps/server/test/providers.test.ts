import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROVIDERS, type ProviderList } from '@hirz/shared';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Privacy page API (PLAN §5.4, ADR 0009). */
const KEY = 'HIBP-KEY-MARKER-7c1e2f9a0b';

let h: Harness;
let admin: Client;
beforeAll(async () => {
  h = await makeHarness();
  admin = (await completeSetup(h)).c;
});
afterAll(async () => h.close());

const status = (list: ProviderList, id: string) => list.providers.find((p) => p.id === id)!;
const expireReauth = () => h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = NULL').run();
const refreshReauth = () =>
  h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = ?').run(Date.now());

describe('providers API', () => {
  it('lists every registered provider, all disabled by default, not yet reviewed', async () => {
    const res = await admin.get('/api/v1/providers');
    expect(res.statusCode).toBe(200);
    const list = res.json() as ProviderList;
    expect(list.providers.map((p) => p.id)).toEqual(PROVIDERS.map((p) => p.id));
    expect(list.providers.every((p) => !p.enabled && !p.hasKey && p.lastUsedAt === null)).toBe(true);
    expect(list).toMatchObject({ egressEnabled: true, reviewed: false });
  });

  it('enables and disables a keyless provider and audits it', async () => {
    let res = await admin.put('/api/v1/admin/providers/xposedornot', { enabled: true });
    expect(res.statusCode).toBe(200);
    expect(status(res.json(), 'xposedornot').enabled).toBe(true);
    res = await admin.put('/api/v1/admin/providers/xposedornot', { enabled: false });
    expect(status(res.json(), 'xposedornot').enabled).toBe(false);
    const audit = (await admin.get('/api/v1/admin/audit')).json();
    expect(audit.entries[0]).toMatchObject({ action: 'provider.update', target: 'xposedornot' });
  });

  it('refuses to enable a key-required provider without a key', async () => {
    const res = await admin.put('/api/v1/admin/providers/hibp_account', { enabled: true });
    expect(res.json().code).toBe('provider_key_required');
  });

  it('requires a fresh re-auth to set an API key', async () => {
    expireReauth();
    const res = await admin.put('/api/v1/admin/providers/hibp_account', { apiKey: KEY });
    expect(res.json().code).toBe('reauth_required');
    // Toggling alone doesn't need re-auth.
    expect((await admin.put('/api/v1/admin/providers/pwned_passwords', { enabled: true })).statusCode).toBe(
      200,
    );
    refreshReauth();
  });

  it('stores the key write-only: never returned, logged, audited or stored in plaintext', async () => {
    let res = await admin.put('/api/v1/admin/providers/hibp_account', { apiKey: KEY, enabled: true });
    expect(res.statusCode).toBe(200);
    expect(status(res.json(), 'hibp_account')).toMatchObject({ enabled: true, hasKey: true });
    expect(res.body).not.toContain(KEY);
    expect(await h.ctx.egress.apiKey('hibp_account')).toBe(KEY);

    res = await admin.get('/api/v1/providers');
    expect(res.body).not.toContain(KEY);
    const audit = await admin.get('/api/v1/admin/audit');
    expect(audit.body).not.toContain(KEY);
    expect(audit.json().entries[0].meta).toMatchObject({ apiKey: 'set' });
    expect(h.logs.join('\n')).not.toContain(KEY);
    const db = JSON.stringify(
      h.ctx.h.sqlite!.client.prepare('SELECT * FROM provider_settings').all(),
      (_k, v) => (v?.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : v),
    );
    expect(db).not.toContain(KEY);
  });

  it('rejects malformed keys and unknown providers', async () => {
    expect((await admin.put('/api/v1/admin/providers/hibp_account', { apiKey: 'short' })).json().code).toBe(
      'validation',
    );
    expect(
      (await admin.put('/api/v1/admin/providers/hibp_account', { apiKey: 'has space key' })).json().code,
    ).toBe('validation');
    expect((await admin.put('/api/v1/admin/providers/nope', { enabled: true })).json().code).toBe(
      'validation',
    );
    expect(
      (await admin.put('/api/v1/admin/providers/xposedornot', { enabled: true, extra: 1 })).json().code,
    ).toBe('validation');
  });

  it('removing the key requires turning the provider off', async () => {
    expect((await admin.put('/api/v1/admin/providers/hibp_account', { apiKey: null })).json().code).toBe(
      'provider_key_required',
    );
    const res = await admin.put('/api/v1/admin/providers/hibp_account', { apiKey: null, enabled: false });
    expect(status(res.json(), 'hibp_account')).toMatchObject({ enabled: false, hasKey: false });
    expect(await h.ctx.egress.apiKey('hibp_account')).toBeUndefined();
  });

  it('marks the provider review step done once', async () => {
    const res = await admin.post('/api/v1/admin/providers/reviewed');
    expect(res.json().reviewed).toBe(true);
    await admin.post('/api/v1/admin/providers/reviewed');
    const audit = (await admin.get('/api/v1/admin/audit')).json();
    expect(audit.entries.filter((e: { action: string }) => e.action === 'provider.reviewed')).toHaveLength(1);
  });
});

describe('demo mode', () => {
  it('reports egress as disabled', async () => {
    const d = await makeHarness({ HIRZ_DEMO_MODE: 'true' });
    try {
      // Demo mode seeds its own admin and skips setup (ADR 0018).
      const c = d.client();
      expect((await c.post('/api/v1/demo/login')).statusCode).toBe(200);
      expect((await c.get('/api/v1/providers')).json().egressEnabled).toBe(false);
    } finally {
      await d.close();
    }
  });
});
