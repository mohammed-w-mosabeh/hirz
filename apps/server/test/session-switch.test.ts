import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addUser, completeSetup, makeHarness, totpNow, type Harness } from './harness.ts';

/**
 * Regression (pre-launch review H1, ADR 0053): signing in as user B while carrying user A's session
 * cookie must not produce a freshly re-authenticated session for A. Before the fix `startSession`
 * rotated A's session (keeping A's user id) and stamped it with a fresh re-auth, so anyone at A's
 * unlocked browser who knew any account's password could pass A's re-auth gate.
 */

let h: Harness;
beforeEach(async () => {
  h = await makeHarness();
});
afterEach(async () => h.close());

describe('login while another user is signed in', () => {
  it('ends A’s session and signs in B; A gains no fresh re-auth', async () => {
    const a = await completeSetup(h);
    const b = await addUser(h, 'bob');
    const PW = 'bob has a long enough password';
    expect((await b.c.put('/api/v1/auth/password', { password: PW })).statusCode).toBe(200);
    const { secret } = (await b.c.post('/api/v1/auth/totp/enroll')).json();
    await b.c.post('/api/v1/auth/totp/verify', { code: await totpNow(secret) });

    const db = h.ctx.h.sqlite!.client;
    // A's session is past its re-auth window.
    db.prepare('UPDATE sessions SET reauth_at = NULL WHERE user_id = ?').run(a.userId);
    const aSessionsBefore = (
      db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ?').get(a.userId) as { n: number }
    ).n;

    const res = await a.c.post('/api/v1/auth/password/login', {
      handle: 'bob',
      password: PW,
      totp: await totpNow(secret, 30),
    });
    expect(res.statusCode, res.body).toBe(200);

    // The browser is now B, not A.
    expect((await a.c.get('/api/v1/me')).json().user.handle).toBe('bob');
    // No session of A carries a re-auth stamp, and A's old session is gone.
    const fresh = db
      .prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND reauth_at IS NOT NULL')
      .get(a.userId) as { n: number };
    expect(fresh.n).toBe(0);
    const aSessionsAfter = (
      db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ?').get(a.userId) as { n: number }
    ).n;
    expect(aSessionsAfter).toBe(aSessionsBefore - 1);
  });

  it('the same user signing in again still rotates (new id, same user)', async () => {
    const b = await addUser(h, 'bob');
    const PW = 'bob has a long enough password';
    await b.c.put('/api/v1/auth/password', { password: PW });
    const { secret } = (await b.c.post('/api/v1/auth/totp/enroll')).json();
    await b.c.post('/api/v1/auth/totp/verify', { code: await totpNow(secret) });
    const before = b.c.cookies.get('hirz_sid');
    const res = await b.c.post('/api/v1/auth/password/login', {
      handle: 'bob',
      password: PW,
      totp: await totpNow(secret, 30),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(b.c.cookies.get('hirz_sid')).not.toBe(before);
    expect((await b.c.get('/api/v1/me')).json().user.handle).toBe('bob');
  });
});

describe('request logs never carry secrets in the URL (review L2, ADR 0053)', () => {
  it('masks invite tokens and range prefixes, drops query strings', async () => {
    const { logUrl } = await import('../src/app.ts');
    expect(logUrl('/api/v1/invites/abcDEF123/accept')).toBe('/api/v1/invites/[redacted]/accept');
    expect(logUrl('/join/abcDEF123')).toBe('/join/[redacted]');
    expect(logUrl('/api/v1/pwned/range/5BAA6')).toBe('/api/v1/pwned/range/[redacted]');
    expect(logUrl('/api/v1/auth/oidc/callback?code=SECRETCODE&state=s')).toBe(
      '/api/v1/auth/oidc/callback?[redacted]',
    );
    expect(logUrl('/api/v1/findings')).toBe('/api/v1/findings');
  });

  it('the live logger applies it', async () => {
    const { c } = await completeSetup(h);
    await c.get('/api/v1/invites/INVITE-TOKEN-MARKER-1');
    await c.get('/api/v1/pwned/range/ABCDE');
    await c.get('/api/v1/findings?status=open&x=QUERY-MARKER-2');
    const logs = h.logs.join('\n');
    expect(logs).toContain('/api/v1/invites/[redacted]');
    for (const m of ['INVITE-TOKEN-MARKER-1', 'range/ABCDE', 'QUERY-MARKER-2']) expect(logs).not.toContain(m);
  });
});
