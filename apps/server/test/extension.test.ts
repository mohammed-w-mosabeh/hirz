import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExtensionDigest } from '@hirz/shared';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Browser extension digest (ADR 0047). */
let h: Harness;
let c: Client;
beforeAll(async () => {
  h = await makeHarness();
  c = (await completeSetup(h)).c;
  await h.ctx.accounts.replaceDataset(
    'twofa',
    new Map([['example.com', { methods: ['totp'], documentation: null, recovery: null }]]),
  );
  await h.ctx.accounts.replaceDataset(
    'passkeys',
    new Map([['example.com', { passwordless: true, mfa: true, documentation: null }]]),
  );
});
afterAll(async () => h.close());

describe('extension digest', () => {
  it('returns site data and minimal account facts, with a read-only token', async () => {
    const add = await c.post('/api/v1/accounts', {
      domain: 'example.com',
      label: 'MARKER-label',
      notes: 'MARKER-notes',
      twofaMethods: ['totp'],
    });
    expect(add.statusCode, add.body).toBe(200);
    const tok = await c.post('/api/v1/me/tokens', { name: 'Extension', scopes: ['read'], expiresInDays: 30 });
    expect(tok.statusCode, tok.body).toBe(200);
    const token = tok.json().token as string;
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/extension/digest',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode, res.body).toBe(200);
    const d = res.json() as ExtensionDigest;
    expect(d.twofa).toEqual({ 'example.com': ['totp'] });
    expect(d.passkeys).toEqual({ 'example.com': 'passwordless' });
    expect(d.accounts).toEqual([{ domain: 'example.com', tier: expect.any(String), methods: ['totp'] }]);
    expect(res.body).not.toContain('MARKER');
  });
});
