import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, type OidcStatus } from '@hirz/shared';
import { exportUser } from '../src/data/export.ts';
import { oidcFetch, type OidcSend } from '../src/egress/oidc.ts';
import { addUser, completeSetup, makeHarness, ORIGIN, type Client, type Harness } from './harness.ts';

/** OIDC sign-in and linking (ADR 0038), against a fake provider that signs real RS256 ID tokens. */

const ISSUER = 'https://idp.test';
const CLIENT_ID = 'hirz';
const SECRET = 'idp-client-secret-value';
const ENV = { HIRZ_OIDC_ISSUER: ISSUER, HIRZ_OIDC_CLIENT_ID: CLIENT_ID, HIRZ_OIDC_CLIENT_SECRET: SECRET };

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

class FakeIdp {
  readonly issuer: string;
  constructor(issuer = ISSUER) {
    this.issuer = issuer;
  }
  readonly key: { privateKey: KeyObject; publicKey: KeyObject } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  readonly codes = new Map<string, { sub: string; nonce: string; challenge: string }>();
  readonly calls: string[] = [];
  /** Tamper hooks. */
  claims: Record<string, unknown> = {};
  down = false;

  /** The provider's login page: the user is `sub`; returns the redirect back to Hirz. */
  authorize(location: string, sub: string): string {
    const u = new URL(location);
    expect(u.origin + u.pathname).toBe(`${ISSUER}/authorize`);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/v1/auth/oidc/callback`);
    const code = randomBytes(12).toString('hex');
    this.codes.set(code, {
      sub,
      nonce: u.searchParams.get('nonce')!,
      challenge: u.searchParams.get('code_challenge')!,
    });
    return `/api/v1/auth/oidc/callback?code=${code}&state=${u.searchParams.get('state')}`;
  }

  idToken(payload: Record<string, unknown>): string {
    const head = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' }));
    const body = b64u(JSON.stringify(payload));
    const sig = sign('sha256', Buffer.from(`${head}.${body}`), this.key.privateKey);
    return `${head}.${body}.${b64u(sig)}`;
  }

  send: OidcSend = async (url, req) => {
    this.calls.push(`${req.method} ${url.href}`);
    if (this.down) throw new Error('connect ECONNREFUSED');
    const json = (status: number, v: unknown) => ({
      status,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify(v)),
    });
    if (url.pathname.endsWith('/.well-known/openid-configuration'))
      return json(200, {
        issuer: this.issuer,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
      });
    if (url.pathname === '/jwks')
      return json(200, {
        keys: [{ ...this.key.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }],
      });
    if (url.pathname === '/token' && req.method === 'POST') {
      // RFC 6749 §2.3.1: id and secret are form-encoded, then Basic.
      const [id, pw] = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64')
        .toString()
        .split(':')
        .map((x) => decodeURIComponent(x));
      expect([id, pw]).toEqual([CLIENT_ID, SECRET]);
      const p = new URLSearchParams(req.body);
      const c = this.codes.get(p.get('code') ?? '');
      this.codes.delete(p.get('code') ?? '');
      const verifier = p.get('code_verifier') ?? '';
      if (!c || b64u(createHash('sha256').update(verifier).digest()) !== c.challenge)
        return json(400, { error: 'invalid_grant' });
      const now = Math.floor(Date.now() / 1000);
      return json(200, {
        access_token: 'at',
        token_type: 'Bearer',
        expires_in: 300,
        id_token: this.idToken({
          iss: ISSUER,
          sub: c.sub,
          aud: CLIENT_ID,
          iat: now,
          exp: now + 300,
          auth_time: now,
          nonce: c.nonce,
          ...this.claims,
        }),
      });
    }
    return json(404, {});
  };
}

/** Run the browser leg: Hirz → provider → Hirz callback. Returns the final redirect. */
async function signIn(c: Client, idp: FakeIdp, sub: string, start?: string): Promise<string> {
  let location = start;
  if (!location) {
    const res = await c.get('/api/v1/auth/oidc/login');
    expect(res.statusCode).toBe(302);
    location = res.headers.location as string;
  }
  const back = await c.get(idp.authorize(location, sub));
  expect(back.statusCode).toBe(302);
  return back.headers.location as string;
}

describe('OIDC config', () => {
  it('needs a client id and exactly one secret source', () => {
    const base = { HIRZ_PUBLIC_URL: ORIGIN };
    expect(() => loadConfig({ ...base, HIRZ_OIDC_ISSUER: ISSUER })).toThrow(/HIRZ_OIDC_CLIENT_ID/);
    expect(() => loadConfig({ ...base, ...ENV, HIRZ_OIDC_CLIENT_SECRET_FILE: '/run/secrets/x' })).toThrow(
      /only one of HIRZ_OIDC_CLIENT_SECRET/,
    );
    expect(loadConfig({ ...base, ...ENV }).oidc).toMatchObject({
      issuer: ISSUER,
      name: 'SSO',
      tokenAuth: 'client_secret_basic',
    });
  });
});

describe('OIDC transport', () => {
  it('only the issuer origin and allowed endpoint origins, same scheme, GET/POST, no credentials in URLs', async () => {
    const seen: string[] = [];
    const f = oidcFetch(ISSUER, async (u) => {
      seen.push(u.href);
      return { status: 200, headers: {}, body: Buffer.from('{}') };
    });
    expect((await f(`${ISSUER}/x`, {})).status).toBe(200);
    await expect(f('https://elsewhere.test/token', {})).rejects.toMatchObject({ code: 'host_not_allowed' });
    await expect(f('http://idp.test/x', {})).rejects.toMatchObject({ code: 'scheme_not_allowed' });
    await expect(f('https://u:p@idp.test/x', {})).rejects.toMatchObject({ code: 'credentials_in_url' });
    await expect(f(`${ISSUER}/x`, { method: 'PUT' })).rejects.toMatchObject({ code: 'scheme_not_allowed' });
    f.allow('https://keys.idp.test/jwks');
    f.allow('http://plain.test/'); // a different scheme is never allowed
    expect((await f('https://keys.idp.test/jwks', {})).status).toBe(200);
    await expect(f('http://plain.test/', {})).rejects.toMatchObject({ code: 'scheme_not_allowed' });
    expect(seen).toEqual([`${ISSUER}/x`, 'https://keys.idp.test/jwks']);
  });
});

describe('OIDC API', () => {
  let h: Harness;
  afterEach(async () => h.close());

  it('off unless configured', async () => {
    h = await makeHarness();
    const c = h.client();
    expect(((await c.get('/api/v1/auth/oidc')).json() as OidcStatus).enabled).toBe(false);
    expect((await c.get('/api/v1/auth/oidc/login')).statusCode).toBe(404);
  });

  it('link while signed in, then sign in with it; never a re-auth; unlink', async () => {
    const idp = new FakeIdp();
    h = await makeHarness(ENV, { oidcSend: idp.send });
    const { c: admin, userId } = await completeSetup(h);
    const anon = h.client();

    let status = (await anon.get('/api/v1/auth/oidc')).json() as OidcStatus;
    expect(status).toMatchObject({ enabled: true, name: 'SSO', linked: null });

    // An unknown subject doesn't get in, and isn't matched by anything like an email.
    expect(await signIn(anon, idp, 'alice')).toBe('/login?oidc=unlinked');

    // Linking needs a recent re-auth and a signed-in user.
    expect((await anon.post('/api/v1/auth/oidc/link')).statusCode).toBe(401);
    const link = await admin.post('/api/v1/auth/oidc/link');
    expect(link.statusCode).toBe(200);
    const url = (link.json() as { url: string }).url;
    expect(new URL(url).searchParams.get('prompt')).toBe('login');
    expect(await signIn(admin, idp, 'alice', url)).toBe('/settings?oidc=linked');
    status = (await admin.get('/api/v1/auth/oidc')).json() as OidcStatus;
    expect(status.linked).toBe(true);

    // Now the subject signs in, to a session without re-auth.
    expect(await signIn(anon, idp, 'alice')).toBe('/');
    const me = (await anon.get('/api/v1/me')).json() as {
      user: { id: string };
      reauthValidUntil: number | null;
    };
    expect(me.user.id).toBe(userId);
    expect(me.reauthValidUntil).toBeNull();
    const user = (await h.ctx.users.byId(userId))!;
    expect((await exportUser(h.ctx, user)).oidcLinks).toMatchObject([{ issuer: ISSUER, subject: 'alice' }]);
    expect((await anon.req('DELETE', '/api/v1/auth/oidc/identity')).statusCode).toBe(401); // reauth_required

    // The same subject can't be linked to a second user.
    const { c: other } = await addUser(h);
    const url2 = ((await other.post('/api/v1/auth/oidc/link')).json() as { url: string }).url;
    expect(await signIn(other, idp, 'alice', url2)).toBe('/settings?oidc=taken');

    const audit = (await h.ctx.audit.list({ limit: 50 })).map((e: { action: string }) => e.action);
    expect(audit).toContain('auth.oidc_linked');
    expect(audit.filter((a: string) => a === 'auth.login_failed').length).toBeGreaterThanOrEqual(1);

    status = (await admin.req('DELETE', '/api/v1/auth/oidc/identity')).json() as OidcStatus;
    expect(status.linked).toBe(false);
    expect(await signIn(h.client(), idp, 'alice')).toBe('/login?oidc=unlinked');
    // The client secret never reaches the logs.
    expect(h.logs.join('\n')).not.toContain(SECRET);
  });

  it('refuses a replayed or missing flow cookie, a wrong nonce, a wrong audience, a provider error', async () => {
    const idp = new FakeIdp();
    h = await makeHarness(ENV, { oidcSend: idp.send });
    const { c: admin } = await completeSetup(h);
    const url = ((await admin.post('/api/v1/auth/oidc/link')).json() as { url: string }).url;
    await signIn(admin, idp, 'bob', url);

    // No flow cookie (e.g. a callback URL replayed in another browser).
    const stray = h.client();
    const start = (await stray.get('/api/v1/auth/oidc/login')).headers.location as string;
    const cb = idp.authorize(start, 'bob');
    const thief = h.client();
    expect((await thief.get(cb)).headers.location).toBe('/login?oidc=expired');
    // Single use: after one callback the flow is gone.
    expect((await stray.get(cb)).headers.location).toBe('/');
    expect((await stray.get(cb)).headers.location).toBe('/login?oidc=expired');

    // Tampered state.
    const s2 = h.client();
    const loc = (await s2.get('/api/v1/auth/oidc/login')).headers.location as string;
    const bad = idp.authorize(loc, 'bob').replace(/state=[^&]+/, 'state=forged');
    expect((await s2.get(bad)).headers.location).toBe('/login?oidc=failed');

    for (const claims of [
      { nonce: 'other' },
      { aud: 'someone-else' },
      { iss: 'https://evil.test' },
      { exp: 1 },
    ]) {
      idp.claims = claims;
      expect(await signIn(h.client(), idp, 'bob')).toBe('/login?oidc=failed');
    }
    idp.claims = {};

    const s3 = h.client();
    const l3 = (await s3.get('/api/v1/auth/oidc/login')).headers.location as string;
    const state = new URL(l3).searchParams.get('state');
    expect(
      (await s3.get(`/api/v1/auth/oidc/callback?error=access_denied&state=${state}`)).headers.location,
    ).toBe('/login?oidc=denied');
  });

  it('an issuer with a path and a trailing slash (Authentik) is used verbatim for discovery', async () => {
    const issuer = `${ISSUER}/application/o/hirz/`;
    const idp = new FakeIdp(issuer);
    h = await makeHarness({ ...ENV, HIRZ_OIDC_ISSUER: issuer }, { oidcSend: idp.send });
    await completeSetup(h);
    const loc = (await h.client().get('/api/v1/auth/oidc/login')).headers.location as string;
    expect(loc.startsWith(`${ISSUER}/authorize?`)).toBe(true);
    expect(idp.calls[0]).toBe(`GET ${issuer}.well-known/openid-configuration`);
  });

  it('a provider that is down sends the user back to the login page, and discovery is retried', async () => {
    const idp = new FakeIdp();
    h = await makeHarness(ENV, { oidcSend: idp.send });
    await completeSetup(h);
    idp.down = true;
    const c = h.client();
    expect((await c.get('/api/v1/auth/oidc/login')).headers.location).toBe('/login?oidc=unavailable');
    idp.down = false;
    const loc = (await c.get('/api/v1/auth/oidc/login')).headers.location as string;
    expect(loc.startsWith(`${ISSUER}/authorize?`)).toBe(true);
  });
});
