import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SoftAuthenticator } from './authenticator.ts';
import {
  completeSetup,
  confirmBackup,
  makeHarness,
  registerPasskey,
  SETUP_CODE,
  setupAdmin,
  totpNow,
  type Harness,
} from './harness.ts';

let h: Harness;
beforeEach(async () => {
  h = await makeHarness();
});
afterEach(async () => {
  vi.useRealTimers();
  await h.close();
});

describe('first-run setup with a passkey', () => {
  it('walks the wizard end to end and records it in the audit log', async () => {
    const c = h.client();
    let status = (await c.get('/api/v1/setup/status')).json();
    expect(status).toMatchObject({
      setupComplete: false,
      masterKeyGenerated: true,
      masterKeyBackupPending: false,
    });

    const bad = await c.post('/api/v1/setup', {
      setupCode: 'WRONG',
      displayName: 'A',
      handle: 'admin',
      locale: 'ar',
    });
    expect(bad.statusCode).toBe(401);

    const { userId } = await setupAdmin(h, c, { locale: 'ar', displayName: 'مدير' });
    const me = (await c.get('/api/v1/me')).json();
    expect(me.user).toMatchObject({ id: userId, locale: 'ar', displayName: 'مدير', role: 'admin' });

    // Setup-session can't reach `user` routes yet.
    expect((await c.get('/api/v1/admin/audit')).json().code).toBe('setup_required');

    const reg = await registerPasskey(h, c, true);
    expect(reg).toMatchObject({ prfSupported: true, setupComplete: false });

    status = (await c.get('/api/v1/setup/status')).json();
    expect(status.masterKeyBackupPending).toBe(true);

    const wrong = await c.post('/api/v1/setup/confirm-key-backup', { acknowledged: true, lastSix: 'xxxxxx' });
    expect(wrong.statusCode).toBe(400);
    status = await confirmBackup(h, c);
    expect(status).toMatchObject({ setupComplete: true, masterKeyBackupConfirmed: true });

    // Setup is now closed.
    expect(
      (
        await c.post('/api/v1/setup', {
          setupCode: SETUP_CODE,
          displayName: 'X',
          handle: 'xxx',
          locale: 'en',
        })
      ).statusCode,
    ).toBe(409);
    expect((await c.get('/api/v1/setup/master-key')).statusCode).toBe(409);

    // Log out, log back in with the passkey.
    expect((await c.post('/api/v1/auth/logout')).statusCode).toBe(200);
    expect((await c.get('/api/v1/me')).statusCode).toBe(401);
    const opts = (await c.post('/api/v1/auth/passkey/login/options')).json();
    const login = await c.post('/api/v1/auth/passkey/login/verify', { response: h.authn.get(opts) });
    expect(login.statusCode).toBe(200);
    expect((await c.get('/api/v1/me')).json().security.passkeys).toHaveLength(1);

    const audit = (await c.get('/api/v1/admin/audit')).json();
    expect(audit.chain).toMatchObject({ valid: true, brokenAt: null });
    const actions = audit.entries.map((e: { action: string }) => e.action).reverse();
    expect(actions).toEqual([
      'setup.code_rejected',
      'setup.admin_created',
      'auth.passkey_added',
      'setup.master_key_viewed',
      'setup.master_key_backup_confirmed',
      'setup.complete',
      'auth.logout',
      'auth.login',
    ]);
    expect(audit.entries[0]).not.toHaveProperty('ipHash');
  });

  it('replaces a half-created admin that never added a credential', async () => {
    const c1 = h.client();
    const first = await setupAdmin(h, c1);
    const c2 = h.client();
    const second = await setupAdmin(h, c2, { handle: 'owner' });
    expect(second.userId).not.toBe(first.userId);
    expect((await c1.get('/api/v1/me')).statusCode).toBe(401); // old session died with the user
    await registerPasskey(h, c2);
    // Now a usable credential exists: another setup attempt is refused.
    expect(await setupAdmin(h, h.client()).catch((e: Error) => e.message)).toMatch(/setup failed/);
  });

  it('rejects a passkey registration from a foreign origin and a replayed challenge', async () => {
    const c = h.client();
    await setupAdmin(h, c);
    const opts = (await c.post('/api/v1/auth/passkey/register/options')).json();
    const res = await c.post('/api/v1/auth/passkey/register/verify', {
      response: h.authn.create(opts, { origin: 'https://evil.example' }),
    });
    expect(res.json().code).toBe('webauthn_failed');
    // Challenge was consumed by the failed attempt.
    const again = await c.post('/api/v1/auth/passkey/register/verify', { response: h.authn.create(opts) });
    expect(again.json().code).toBe('challenge_expired');
  });

  it('rejects a login assertion for an unknown credential', async () => {
    const { c } = await completeSetup(h);
    await c.post('/api/v1/auth/logout');
    const opts = (await c.post('/api/v1/auth/passkey/login/options')).json();
    const stranger = new SoftAuthenticator('http://localhost:8080', 'localhost');
    stranger.create({ challenge: 'x', user: { id: 'eA' } });
    const res = await c.post('/api/v1/auth/passkey/login/verify', { response: stranger.get(opts) });
    expect(res.json().code).toBe('invalid_credentials');
  });
});

describe('password + TOTP fallback', () => {
  async function passwordSetup() {
    const c = h.client();
    await setupAdmin(h, c);
    expect((await c.put('/api/v1/auth/password', { password: 'short' })).statusCode).toBe(400);
    expect(
      (await c.put('/api/v1/auth/password', { password: 'correct horse battery staple' })).statusCode,
    ).toBe(200);
    const { secret, otpauthUrl } = (await c.post('/api/v1/auth/totp/enroll')).json();
    expect(otpauthUrl).toContain('issuer=Hirz');
    expect((await c.post('/api/v1/auth/totp/verify', { code: '000000' })).statusCode).toBe(401);
    const v = await c.post('/api/v1/auth/totp/verify', { code: await totpNow(secret) });
    expect(v.json()).toMatchObject({ ok: true, setupComplete: false });
    await confirmBackup(h, c);
    return { c, secret };
  }

  it('completes setup and signs in with password + TOTP, rejecting replays', async () => {
    const { c, secret } = await passwordSetup();
    await c.post('/api/v1/auth/logout');
    const noTotp = await c.post('/api/v1/auth/password/login', {
      handle: 'admin',
      password: 'correct horse battery staple',
    });
    expect(noTotp.json().code).toBe('totp_required');
    const code = await totpNow(secret, 30);
    const ok = await c.post('/api/v1/auth/password/login', {
      handle: 'ADMIN',
      password: 'correct horse battery staple',
      totp: code,
    });
    expect(ok.statusCode).toBe(200);
    await c.post('/api/v1/auth/logout');
    const replay = await c.post('/api/v1/auth/password/login', {
      handle: 'admin',
      password: 'correct horse battery staple',
      totp: code,
    });
    expect(replay.json().code).toBe('invalid_credentials');
  });

  it('applies progressive backoff after repeated failures', async () => {
    await passwordSetup();
    const c = h.client();
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push(
        (await c.post('/api/v1/auth/password/login', { handle: 'admin', password: 'nope', totp: '123456' }))
          .statusCode,
      );
    }
    expect(codes).toEqual([401, 401, 401, 401, 429]);
    const unknown = await c.post('/api/v1/auth/password/login', {
      handle: 'ghost',
      password: 'nope',
      totp: '123456',
    });
    expect(unknown.statusCode).toBe(429); // per-ip lock also applies
  });
});

describe('sessions, CSRF and re-auth', () => {
  it('requires the CSRF token and same Origin on state changes', async () => {
    const { c } = await completeSetup(h);
    expect(
      (await c.req('PATCH', '/api/v1/me', { theme: 'dark' }, { 'x-csrf-token': 'bogus' })).json().code,
    ).toBe('csrf_invalid');
    c.origin = 'https://evil.example';
    expect((await c.patch('/api/v1/me', { theme: 'dark' })).json().code).toBe('origin_invalid');
    c.origin = undefined;
    expect((await c.patch('/api/v1/me', { theme: 'dark' })).json().code).toBe('origin_invalid');
    c.origin = 'http://localhost:8080';
    const ok = await c.patch('/api/v1/me', { theme: 'dark', locale: 'ar', numerals: 'arab' });
    expect(ok.json().user).toMatchObject({ theme: 'dark', locale: 'ar', numerals: 'arab' });
    expect((await c.patch('/api/v1/me', { role: 'admin' })).statusCode).toBe(400); // strict schema
  });

  it('sets a hardened session cookie and rotates it on login', async () => {
    const c = h.client();
    const res = await c.post('/api/v1/setup', {
      setupCode: SETUP_CODE,
      displayName: 'A',
      handle: 'admin',
      locale: 'en',
    });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/hirz_sid=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const sid1 = c.cookies.get('hirz_sid');
    await registerPasskey(h, c);
    await confirmBackup(h, c);
    const opts = (await c.post('/api/v1/auth/passkey/login/options')).json();
    await c.post('/api/v1/auth/passkey/login/verify', { response: h.authn.get(opts) });
    expect(c.cookies.get('hirz_sid')).not.toBe(sid1);
    // The old id no longer works.
    const stale = h.client();
    stale.cookies.set('hirz_sid', sid1!);
    expect((await stale.get('/api/v1/me')).statusCode).toBe(401);
  });

  it('requires a recent re-auth to add a passkey after setup', async () => {
    const { c } = await completeSetup(h);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 6 * 60_000);
    expect((await c.post('/api/v1/auth/passkey/register/options')).json().code).toBe('reauth_required');
    const ro = (await c.post('/api/v1/auth/reauth/options')).json();
    const ra = await c.post('/api/v1/auth/reauth', { method: 'passkey', response: h.authn.get(ro) });
    expect(ra.statusCode).toBe(200);
    expect(ra.json().reauthValidUntil).toBeGreaterThan(Date.now());
    expect((await c.post('/api/v1/auth/passkey/register/options')).statusCode).toBe(200);
  });

  it('expires idle sessions', async () => {
    const { c } = await completeSetup(h);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 8 * 24 * 3600_000);
    expect((await c.get('/api/v1/me')).statusCode).toBe(401);
  });
});
