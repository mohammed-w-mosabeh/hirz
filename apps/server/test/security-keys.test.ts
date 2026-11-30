import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateKey, wrapKey } from '@hirz/crypto';
import { newId } from '@hirz/db';
import type { Account, Finding, SecurityKey } from '@hirz/shared';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Security key inventory (ADR 0022). */

let h: Harness;
let c: Client;

beforeEach(async () => {
  h = await makeHarness();
  ({ c } = await completeSetup(h));
});
afterEach(async () => h.close());

async function otherUser(): Promise<Client> {
  const id = newId('usr');
  await h.ctx.users.insert({
    id,
    handle: 'other',
    displayName: 'Other',
    role: 'user',
    locale: 'en',
    timezone: 'UTC',
    theme: 'system',
    numerals: 'latn',
    threatProfile: 'everyday',
    dekWrapped: Buffer.from(
      await wrapKey(h.ctx.keys.kek, await generateKey(), { table: 'users', rowId: id }),
    ),
    csSalt: null,
    csMode: 'none',
    settingsJson: {},
    createdAt: Date.now(),
    lastActiveAt: null,
  });
  const { id: sid, row } = await h.ctx.sessions.create(id, { reauth: true });
  const o = h.client();
  o.cookies.set('hirz_sid', sid);
  o.csrf = row.csrfToken;
  return o;
}

const account = async (cl: Client, domain: string, extra: Record<string, unknown> = {}) =>
  (await cl.post('/api/v1/accounts', { domain, tier: 'critical', ...extra })).json() as Account;
const accounts = async () => (await c.get('/api/v1/accounts')).json().accounts as Account[];
const findings = async () =>
  ((await c.get('/api/v1/findings')).json().findings as Finding[]).filter((f) => f.status === 'open');

describe('security keys', () => {
  it('creates, lists, edits and deletes keys; the location is encrypted at rest', async () => {
    const a = await account(c, 'mail.example');
    const res = await c.post('/api/v1/security-keys', {
      kind: 'hardware',
      label: 'Blue key',
      model: 'YubiKey 5C',
      location: 'Marker-Location-Safe',
      accountIds: [a.id, a.id],
    });
    expect(res.statusCode, res.body).toBe(200);
    const k = res.json() as SecurityKey;
    expect(k).toMatchObject({ kind: 'hardware', label: 'Blue key', model: 'YubiKey 5C', accountIds: [a.id] });
    expect(k.location).toBe('Marker-Location-Safe');
    const raw = h.ctx.h.sqlite!.client.prepare('SELECT * FROM security_keys').all();
    expect(JSON.stringify(raw)).not.toContain('Marker-Location-Safe');
    expect(JSON.stringify(raw)).toContain('Blue key');

    const edited = (
      await c.req('PATCH', `/api/v1/security-keys/${k.id}`, { location: '', model: '' })
    ).json();
    expect(edited).toMatchObject({ location: '', model: '' });
    expect((await c.get('/api/v1/security-keys')).json().keys).toHaveLength(1);
    expect((await c.req('DELETE', `/api/v1/security-keys/${k.id}`)).statusCode).toBe(204);
    expect((await c.get('/api/v1/security-keys')).json().keys).toEqual([]);
    const audit = (await h.ctx.audit.list({ limit: 50 })).map((e) => e.action);
    expect(audit).toEqual(
      expect.arrayContaining(['security_key.add', 'security_key.update', 'security_key.remove']),
    );
  });

  it('validates input and refuses other users’ keys and accounts', async () => {
    expect((await c.post('/api/v1/security-keys', { kind: 'usb', label: 'x' })).statusCode).toBe(400);
    expect((await c.post('/api/v1/security-keys', { kind: 'hardware', label: '' })).statusCode).toBe(400);
    expect(
      (await c.post('/api/v1/security-keys', { kind: 'hardware', label: 'x', location: 'y'.repeat(121) }))
        .statusCode,
    ).toBe(400);
    const o = await otherUser();
    const theirs = await account(o, 'theirs.example');
    const theirKey = (await o.post('/api/v1/security-keys', { kind: 'hardware', label: 'Theirs' })).json();
    expect(
      (
        await c.post('/api/v1/security-keys', { kind: 'hardware', label: 'x', accountIds: [theirs.id] })
      ).json().code,
    ).toBe('validation');
    const mine = (await c.post('/api/v1/security-keys', { kind: 'hardware', label: 'Mine' })).json();
    expect(
      (await c.req('PUT', `/api/v1/security-keys/${mine.id}/accounts`, { accountIds: [theirs.id] })).json()
        .code,
    ).toBe('validation');
    for (const [m, u, b] of [
      ['PATCH', `/api/v1/security-keys/${theirKey.id}`, { label: 'pwned' }],
      ['PUT', `/api/v1/security-keys/${theirKey.id}/accounts`, { accountIds: [] }],
      ['DELETE', `/api/v1/security-keys/${theirKey.id}`, undefined],
    ] as const)
      expect((await c.req(m, u, b)).json().code, `${m} ${u}`).toBe('not_found');
    expect((await o.get('/api/v1/security-keys')).json().keys[0].label).toBe('Theirs');
  });

  it('enrolled keys add methods; one key without a backup is a crit_single_key finding', async () => {
    const a = await account(c, 'mail.example');
    const k = (await c.post('/api/v1/security-keys', { kind: 'hardware', label: 'Only key' })).json();
    await c.req('PUT', `/api/v1/security-keys/${k.id}/accounts`, { accountIds: [a.id] });
    let acc = (await accounts()).find((x) => x.id === a.id)!;
    expect(acc.effectiveMethods).toContain('hardware_key');
    expect(acc.keyIds).toEqual([k.id]);
    expect(acc.hardening!.find((i) => i.item === 'phishing_resistant')!.state).toBe('done');
    let open = (await findings()).map((f) => f.kind);
    expect(open).toContain('crit_single_key');
    expect(open).not.toContain('crit_phishing_resistant');

    // A passkey provider as the second key is a backup.
    const p = (
      await c.post('/api/v1/security-keys', { kind: 'passkey_provider', label: 'Phone', accountIds: [a.id] })
    ).json();
    acc = (await accounts()).find((x) => x.id === a.id)!;
    expect(acc.effectiveMethods).toEqual(expect.arrayContaining(['hardware_key', 'passkey']));
    expect((await findings()).map((f) => f.kind)).not.toContain('crit_single_key');

    // Back to one key, but recovery codes stored: still fine.
    await c.req('DELETE', `/api/v1/security-keys/${p.id}`);
    await c.req('PATCH', `/api/v1/accounts/${a.id}`, {
      recovery: { emailIdentityId: null, phoneIdentityId: null, codesStored: true, verified: false },
    });
    open = (await findings()).map((f) => f.kind);
    expect(open).not.toContain('crit_single_key');

    // Deleting the account drops its enrollments.
    await c.req('DELETE', `/api/v1/accounts/${a.id}`);
    expect((await c.get('/api/v1/security-keys')).json().keys[0].accountIds).toEqual([]);
  });
});
