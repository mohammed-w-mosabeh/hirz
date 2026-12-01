import { getTableName } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sqliteSchema } from '@hirz/db';
import type { Account, AccountList, DerivedEntry, SpofReport } from '@hirz/shared';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Account inventory, datasets and SMS SPOF (ADR 0013). Fake transport only. */

const WRAP = { kind: 'passphrase', credentialId: null, salt: 'A'.repeat(22), wrapped: 'B'.repeat(80) };
const NOTES = 'Marker-Note-7731 recovery sheet';
const LOCATION = 'Marker-Location-Safe-42';
const PHONE = '+44 7700 900123';

interface Up {
  calls: TransportRequest[];
  twofa: { status: number; body: string };
  passkeys: { status: number; body: string };
}
const json = (status: number, body: string): TransportResponse => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: Buffer.from(body),
});

let h: Harness;
let c: Client;
let up: Up;

beforeEach(async () => {
  up = {
    calls: [],
    twofa: {
      status: 200,
      body: JSON.stringify({
        'gmail.com': { methods: ['sms', 'totp', 'u2f'], documentation: 'https://support.google.com/2fa' },
        'smsonly.test': { methods: ['sms'] },
        'evil.test': { methods: ['totp'], documentation: 'javascript:alert(1)' },
      }),
    },
    passkeys: {
      status: 200,
      body: JSON.stringify({ 'gmail.com': { passwordless: 'allowed', mfa: 'allowed' } }),
    },
  };
  h = await makeHarness(
    {},
    {
      transport: async (req) => {
        up.calls.push(req);
        if (req.url.hostname === 'api.2fa.directory') return json(up.twofa.status, up.twofa.body);
        if (req.url.hostname === 'passkeys-api.2fa.directory')
          return json(up.passkeys.status, up.passkeys.body);
        return json(404, '{}');
      },
    },
  );
  c = (await completeSetup(h)).c;
});
afterEach(async () => h.close());

const entry = (over: Partial<DerivedEntry> = {}): DerivedEntry => ({
  domain: 'example.com',
  usernameBidx: 'u'.repeat(16),
  strength: 4,
  crackBucket: 'centuries',
  lengthBucket: '16to19',
  pwnedCount: 0,
  reuseGroup: 'r'.repeat(16),
  urlInsecure: false,
  hasTotp: false,
  hasPasskey: false,
  pwModifiedAt: null,
  ...over,
});
async function importEntries(entries: DerivedEntry[], sourceType = 'chromium') {
  if ((await c.get('/api/v1/me/client-secret')).json().wraps.length === 0)
    await c.post('/api/v1/me/client-secret/wraps', WRAP);
  const res = await c.post('/api/v1/imports', { sourceType, via: 'web', entries, skipped: 0 });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: string };
}
const list = async () => (await c.get('/api/v1/accounts')).json() as AccountList;
const byDomain = async (d: string) => (await list()).accounts.find((a) => a.domain === d)!;

function dumpDb(): string {
  const client = h.ctx.h.sqlite!.client;
  return Object.values(sqliteSchema)
    .flatMap((t) => client.prepare(`SELECT * FROM "${getTableName(t)}"`).all())
    .map((row) =>
      JSON.stringify(row, (_k, v) =>
        v && typeof v === 'object' && v.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : v,
      ),
    )
    .join('\n');
}

describe('inventory from imports', () => {
  it('creates accounts with suggested tiers, dedupes and reflects vault 2FA', async () => {
    await importEntries([
      entry({ domain: 'gmail.com', hasTotp: true }),
      entry({ domain: 'gmail.com', usernameBidx: 'v'.repeat(16) }),
      entry({ domain: 'example.com' }),
      entry({ domain: null, usernameBidx: null }),
    ]);
    // A second manager with the same login doesn't duplicate it.
    await importEntries([entry({ domain: 'example.com', hasPasskey: true })], 'firefox');
    const { accounts } = await list();
    expect(accounts.map((a) => a.domain).sort()).toEqual(['example.com', 'gmail.com', 'gmail.com']);
    const gmail = accounts.find((a) => a.domain === 'gmail.com' && a.effectiveMethods.includes('totp'))!;
    expect(gmail).toMatchObject({ tier: 'critical', category: 'email', source: 'import', inVault: true });
    expect(gmail.hardening).not.toBeNull();
    const ex = accounts.find((a) => a.domain === 'example.com')!;
    expect(ex).toMatchObject({ tier: 'normal', effectiveMethods: ['passkey'], hardening: null });
    const linked = h.ctx.h
      .sqlite!.client.prepare('SELECT count(*) n FROM vault_entries WHERE account_id IS NOT NULL')
      .get();
    expect((linked as { n: number }).n).toBe(4);
  });

  it('removes unedited accounts with their import but keeps edited ones', async () => {
    const imp = await importEntries([entry({ domain: 'keep.test' }), entry({ domain: 'drop.test' })]);
    const keep = await byDomain('keep.test');
    await c.patch(`/api/v1/accounts/${keep.id}`, { tier: 'high' });
    expect((await c.req('DELETE', `/api/v1/imports/${imp.id}`)).statusCode).toBe(204);
    const { accounts } = await list();
    expect(accounts.map((a) => [a.domain, a.inVault, a.tier, a.tierSource])).toEqual([
      ['keep.test', false, 'high', 'user'],
    ]);
  });

  it('deleting an imported account hides it instead of recreating it', async () => {
    await importEntries([entry({ domain: 'gone.test' })]);
    const a = await byDomain('gone.test');
    expect((await c.req('DELETE', `/api/v1/accounts/${a.id}`)).statusCode).toBe(204);
    await importEntries([entry({ domain: 'gone.test' })]);
    const rows = (await list()).accounts.filter((x) => x.domain === 'gone.test');
    expect(rows.map((x) => x.status)).toEqual(['deleted']);
  });
});

describe('manual accounts', () => {
  async function phone() {
    const res = await c.post('/api/v1/identities', { type: 'phone', value: PHONE });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { id: string; monitor: boolean; value: string };
  }

  it('CRUD with encrypted notes, tier reset and review stamp', async () => {
    const res = await c.post('/api/v1/accounts', {
      domain: 'Bank.Example.COM',
      twofaMethods: ['sms', 'sms', 'totp'],
      notes: NOTES,
      codesLocation: LOCATION,
    });
    expect(res.statusCode, res.body).toBe(200);
    const a = res.json() as Account;
    expect(a).toMatchObject({ domain: 'bank.example.com', label: 'bank.example.com', source: 'manual' });
    expect(a.twofaMethods).toEqual(['sms', 'totp']);
    expect(a.notes).toBe(NOTES);
    expect(a.codesLocation).toBe(LOCATION);

    const upd = (
      await c.patch(`/api/v1/accounts/${a.id}`, { tier: 'critical', reviewed: true, notes: '' })
    ).json();
    expect(upd).toMatchObject({ tier: 'critical', tierSource: 'user', notes: '', codesLocation: LOCATION });
    expect(upd.lastReviewedAt).toBeGreaterThan(0);
    expect((await c.patch(`/api/v1/accounts/${a.id}`, { tier: null })).json()).toMatchObject({
      tier: 'normal',
      tierSource: 'auto',
    });

    const db = dumpDb();
    expect(db).not.toContain('Marker-Note');
    expect(db).not.toContain(LOCATION);
    expect(h.logs.join('\n')).not.toContain(LOCATION);

    expect((await c.req('DELETE', `/api/v1/accounts/${a.id}`)).statusCode).toBe(204);
    expect((await list()).accounts).toEqual([]);
  });

  it('validates domains and identity references', async () => {
    for (const domain of ['not a domain', 'javascript:alert(1)', 'localhost', `${'a'.repeat(64)}.com`])
      expect((await c.post('/api/v1/accounts', { domain })).json().code, domain).toBe('validation');
    expect((await c.post('/api/v1/accounts', { domain: 'x.com', extra: 1 })).json().code).toBe('validation');
    const email = (await c.post('/api/v1/identities', { type: 'email', value: 'me@example.test' })).json();
    // An email can't be the SMS phone, and unknown ids are rejected.
    expect((await c.post('/api/v1/accounts', { domain: 'x.com', twofaPhoneId: email.id })).json().code).toBe(
      'validation',
    );
    expect((await c.post('/api/v1/accounts', { domain: 'x.com', identityId: 'idn_nope' })).json().code).toBe(
      'validation',
    );
    expect((await c.post('/api/v1/accounts', { domain: 'x.com', identityId: email.id })).statusCode).toBe(
      200,
    );
  });

  it('phone identities are stored encrypted, never monitored and never sent upstream', async () => {
    await h.ctx.providers.update('xposedornot', { enabled: true }, 'test');
    const p = await phone();
    expect(p).toMatchObject({ value: '+447700900123', monitor: false });
    expect((await c.post(`/api/v1/identities/${p.id}/check`)).json().code).toBe('validation');
    await h.ctx.worker.runDue();
    expect(up.calls.some((r) => r.url.toString().includes('7700900123'))).toBe(false);
    expect(dumpDb()).not.toContain('7700900123');
  });

  it('SMS SPOF report and carrier lock', async () => {
    const p = await phone();
    const mk = (body: object) => c.post('/api/v1/accounts', body).then((r) => r.json() as Account);
    const bank = await mk({
      domain: 'bank.test',
      tier: 'critical',
      twofaMethods: ['sms'],
      twofaPhoneId: p.id,
    });
    await mk({ domain: 'shop.test', twofaMethods: ['totp'], smsFallback: true });
    await mk({ domain: 'safe.test', twofaMethods: ['passkey'] });
    let r = (await c.get('/api/v1/accounts/sms-spof')).json() as SpofReport;
    expect(r.groups.map((g) => [g.phoneIdentityId, g.accounts.map((a) => a.domain)])).toEqual([
      [p.id, ['bank.test']],
      [null, ['shop.test']],
    ]);
    expect(r.groups[0]!.accounts[0]).toMatchObject({ id: bank.id, soleFactor: true, via: ['twofa'] });

    r = (
      await c.put('/api/v1/accounts/sms-spof/carrier-lock', { phoneIdentityId: p.id, locked: true })
    ).json();
    expect(r.groups[0]!.carrierLocked).toBe(true);
    expect((await c.get('/api/v1/accounts/sms-spof')).json().groups[0].carrierLocked).toBe(true);
    expect(
      (
        await c.put('/api/v1/accounts/sms-spof/carrier-lock', { phoneIdentityId: 'idn_x', locked: true })
      ).json().code,
    ).toBe('validation');

    // Deleting the phone drops the reference instead of leaving a dangling id.
    await c.req('DELETE', `/api/v1/identities/${p.id}`);
    r = (await c.get('/api/v1/accounts/sms-spof')).json();
    expect(r.groups.map((g) => g.phoneIdentityId)).toEqual([null]);
  });
});

describe('datasets', () => {
  const enableBoth = async () => {
    await h.ctx.providers.update('twofa_directory', { enabled: true }, 'test');
    await h.ctx.providers.update('passkeys_directory', { enabled: true }, 'test');
  };

  it('is off until enabled, then syncs and annotates accounts with safe links only', async () => {
    expect((await c.post('/api/v1/admin/datasets/sync')).json().code).toBe('provider_disabled');
    await c.post('/api/v1/accounts', { domain: 'mail.gmail.com' });
    await c.post('/api/v1/accounts', { domain: 'evil.test' });
    expect((await byDomain('mail.gmail.com')).site).toEqual({ twofa: null, passkeys: null, deletion: null });

    await enableBoth();
    expect((await c.post('/api/v1/admin/datasets/sync')).statusCode).toBe(202);
    await h.ctx.worker.runDue();
    const data = await list();
    expect(data.datasets.twofaSyncedAt).toBeGreaterThan(0);
    expect(data.datasets.passkeysSyncedAt).toBeGreaterThan(0);
    const g = data.accounts.find((a) => a.domain === 'mail.gmail.com')!;
    expect(g.site.twofa).toEqual({
      methods: ['sms', 'totp', 'u2f'],
      documentation: 'https://support.google.com/2fa',
      recovery: null,
    });
    expect(g.site.passkeys).toMatchObject({ passwordless: true, mfa: true });
    expect(data.accounts.find((a) => a.domain === 'evil.test')!.site.twofa!.documentation).toBeNull();
    expect(up.calls.map((r) => r.url.toString()).sort()).toEqual([
      'https://api.2fa.directory/v4/all.json',
      'https://passkeys-api.2fa.directory/v1/all.json',
    ]);
  });

  it('keeps the previous copy when an upstream answer is broken', async () => {
    await enableBoth();
    await h.ctx.datasetSync.sync();
    up.twofa = { status: 200, body: '{}' };
    up.passkeys = { status: 200, body: 'not json' };
    await expect(h.ctx.datasetSync.sync()).rejects.toThrow();
    await c.post('/api/v1/accounts', { domain: 'smsonly.test', tier: 'critical', twofaMethods: ['sms'] });
    const a = await byDomain('smsonly.test');
    expect(a.site.twofa!.methods).toEqual(['sms']);
    expect(Object.fromEntries(a.hardening!.map((x) => [x.item, x.state]))).toMatchObject({
      phishing_resistant: 'na',
      no_sms: 'na',
    });
  });

  it('schedules weekly only when a dataset provider is enabled', async () => {
    const plan = async () =>
      (await Promise.all(h.ctx.datasetSync.schedules.map((s) => s(Date.now())))).flat();
    expect(await plan()).toEqual([]);
    await enableBoth();
    expect((await plan()).map((j) => j.kind)).toEqual(['datasets-sync']);
  });
});

describe('service-breached wiring', () => {
  it('matches newly catalogued breaches against account domains', async () => {
    await c.post('/api/v1/accounts', { domain: 'shop.breached.test' });
    const catalog = { items: [] as object[] };
    const fake = {
      fetchCatalog: async () => catalog.items as never,
    };
    (h.ctx.breachService as unknown as { catalog: typeof fake }).catalog = fake;
    await h.ctx.breachService.syncCatalog();
    catalog.items = [
      {
        provider: 'hibp',
        providerKey: 'Breached',
        name: 'Breached',
        title: 'Breached Shop',
        domain: 'breached.test',
        breachDate: '2026-11-01',
        addedDate: Date.now(),
        modifiedDate: Date.now(),
        pwnCount: 10,
        dataClasses: ['Passwords'],
        flags: {},
        description: null,
      },
    ];
    const { matches } = await h.ctx.breachService.syncCatalog();
    const acc = await byDomain('shop.breached.test');
    expect(matches).toEqual([expect.objectContaining({ accountId: acc.id })]);
    expect(acc.knownBreaches.map((b) => b.name)).toEqual(['Breached']);
    const audit = (await c.get('/api/v1/admin/audit')).json().entries as { action: string; target: string }[];
    expect(audit.some((e) => e.action === 'breach.service_match' && e.target === acc.id)).toBe(true);
  });
});
