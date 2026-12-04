import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApiTokenCreated, ApiTokenList } from '@hirz/shared';
import { exportUser } from '../src/data/export.ts';
import { addUser, completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Personal API tokens (ADR 0040). */

const DAY = 86_400_000;
let h: Harness;
let c: Client;
let userId: string;

beforeEach(async () => {
  h = await makeHarness();
  ({ c, userId } = await completeSetup(h));
});
afterEach(async () => h.close());

const create = async (body: object, cl = c) => {
  const res = await cl.post('/api/v1/me/tokens', body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as ApiTokenCreated;
};
/** A bare request with only the token: no cookie, no CSRF header. */
const asToken = (token: string, method: string, url: string, body?: unknown) =>
  h.app.inject({
    method: method as 'GET',
    url,
    headers: { authorization: `Bearer ${token}`, origin: 'http://localhost:8080' },
    ...(body !== undefined ? { payload: body as object } : {}),
  });
const code = (res: { json(): { code?: string } }) => res.json().code;

describe('personal API tokens', () => {
  it('shown once, stored only as a hash, never logged; creation needs a re-auth', async () => {
    const { token, apiToken } = await create({ name: 'Homepage', scopes: ['read'] });
    expect(token).toMatch(/^hirz_pat_[A-Za-z0-9_-]{43}$/);
    expect(apiToken).toMatchObject({ name: 'Homepage', scopes: ['read'], lastUsedAt: null });
    expect(apiToken.expiresAt - apiToken.createdAt).toBe(90 * DAY);
    const dump = JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM api_tokens').all());
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(token.slice('hirz_pat_'.length));
    expect(JSON.stringify((await c.get('/api/v1/me/tokens')).json())).not.toContain(token);

    await asToken(token, 'GET', '/api/v1/score');
    expect(h.logs.join('')).not.toContain(token.slice('hirz_pat_'.length));

    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = NULL').run();
    expect(code(await c.post('/api/v1/me/tokens', { name: 'x', scopes: ['read'] }))).toBe('reauth_required');
  });

  it('read reaches GET routes only; write reaches writes only, without a CSRF token', async () => {
    const read = (await create({ name: 'r', scopes: ['read'] })).token;
    const write = (await create({ name: 'w', scopes: ['write'] })).token;
    expect((await asToken(read, 'GET', '/api/v1/score')).statusCode).toBe(200);
    expect((await asToken(read, 'GET', '/api/v1/findings')).statusCode).toBe(200);
    expect(code(await asToken(read, 'POST', '/api/v1/accounts', { domain: 'example.com' }))).toBe(
      'forbidden',
    );
    expect(code(await asToken(write, 'GET', '/api/v1/score'))).toBe('forbidden');
    const res = await asToken(write, 'POST', '/api/v1/accounts', { domain: 'example.com' });
    expect(res.statusCode, res.body).toBe(200);
    expect(
      (await c.get('/api/v1/accounts')).json().accounts.map((a: { domain: string }) => a.domain),
    ).toContain('example.com');

    // Like curl: no Origin header, no cookie.
    const bare = await h.app.inject({
      method: 'POST',
      url: '/api/v1/accounts',
      headers: { authorization: `Bearer ${write}` },
      payload: { domain: 'curl.example' },
    });
    expect(bare.statusCode, bare.body).toBe(200);
    // With a cookie as well, the Origin check applies as for any browser request.
    const mixed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/accounts',
      headers: { authorization: `Bearer ${write}`, cookie: 'x=1' },
      payload: { domain: 'mixed.example' },
    });
    expect(mixed.json().code).toBe('origin_invalid');
  });

  it('never reaches key material, re-auth routes, legacy, admin routes or the tokens themselves', async () => {
    const t = (await create({ name: 'all', scopes: ['read', 'write'] })).token;
    for (const [m, u] of [
      ['GET', '/api/v1/me/export'],
      ['GET', '/api/v1/me/client-secret'],
      ['GET', '/api/v1/me/tokens'],
      ['POST', '/api/v1/me/tokens'],
      ['GET', '/api/v1/cli/me'],
      ['GET', '/api/v1/legacy'],
      ['GET', '/api/v1/admin/audit'],
      ['DELETE', '/api/v1/me'],
    ] as const)
      expect(code(await asToken(t, m, u, m === 'GET' ? undefined : {})), `${m} ${u}`).toBe('forbidden');
  });

  it('expired, revoked and unknown tokens are unauthenticated', async () => {
    const a = await create({ name: 'a', scopes: ['read'], expiresInDays: 1 });
    const b = await create({ name: 'b', scopes: ['read'] });
    h.ctx.h.sqlite!.client.prepare('UPDATE api_tokens SET expires_at = 1 WHERE id = ?').run(a.apiToken.id);
    expect(code(await asToken(a.token, 'GET', '/api/v1/score'))).toBe('unauthenticated');
    const list = (await c.req('DELETE', `/api/v1/me/tokens/${b.apiToken.id}`)).json() as ApiTokenList;
    expect(list.tokens.map((x) => x.id)).toEqual([a.apiToken.id]);
    expect(code(await asToken(b.token, 'GET', '/api/v1/score'))).toBe('unauthenticated');
    expect(code(await asToken(`hirz_pat_${'z'.repeat(43)}`, 'GET', '/api/v1/score'))).toBe('unauthenticated');
    expect(code(await c.post('/api/v1/me/tokens', { name: 'x', scopes: ['read'], expiresInDays: 400 }))).toBe(
      'validation',
    );
    expect(code(await c.post('/api/v1/me/tokens', { name: 'x', scopes: [] }))).toBe('validation');
  });

  it('per user: another user sees and revokes nothing; tokens act as their owner', async () => {
    const mine = await create({ name: 'mine', scopes: ['read'] });
    const { c: other } = await addUser(h);
    expect((await other.get('/api/v1/me/tokens')).json().tokens).toEqual([]);
    expect(code(await other.req('DELETE', `/api/v1/me/tokens/${mine.apiToken.id}`))).toBe('not_found');
    const theirs = (await create({ name: 'theirs', scopes: ['read'] }, other)).token;
    await c.post('/api/v1/accounts', { domain: 'mine-only.example' });
    const seen = (await asToken(theirs, 'GET', '/api/v1/accounts')).json().accounts as { domain: string }[];
    expect(seen.map((a) => a.domain)).not.toContain('mine-only.example');
  });

  it('records last use, does not count as legacy activity, is audited and exported without hashes', async () => {
    const { token, apiToken } = await create({ name: 'ha', scopes: ['read'] });
    await h.ctx.users.update(userId, { lastActiveAt: 1000 });
    await asToken(token, 'GET', '/api/v1/score');
    expect((await h.ctx.users.byId(userId))!.lastActiveAt).toBe(1000);
    const listed = (await c.get('/api/v1/me/tokens')).json() as ApiTokenList;
    expect(listed.tokens[0]!.lastUsedAt).toBeTypeOf('number');
    const exported = (await exportUser(h.ctx, (await h.ctx.users.byId(userId))!)).apiTokens;
    expect(exported).toMatchObject([{ id: apiToken.id, name: 'ha', scopes: ['read'] }]);
    expect(JSON.stringify(exported)).not.toMatch(/hash/i);
    const audit = (await h.ctx.audit.list({ limit: 50 })).map((e: { action: string }) => e.action);
    expect(audit).toContain('token.created');
  });
});
