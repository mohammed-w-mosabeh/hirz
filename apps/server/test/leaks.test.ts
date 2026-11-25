import { createHash } from 'node:crypto';
import { getTableName } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toBase64Url } from '@hirz/crypto';
import { sqliteSchema } from '@hirz/db';
import { confirmBackup, makeHarness, setupAdmin, totpNow, type Harness } from './harness.ts';

/**
 * Secret-leak invariants (PLAN §5.1 item 4, §18.4): plaintext passwords (and their unsalted SHA-1/
 * SHA-256), TOTP secrets, the master key and session IDs never appear in logs or DB rows.
 */
const PASSWORD = 'Marker-Password-Zq81!xv';
const hashes = (s: string) => [
  createHash('sha1').update(s).digest('hex'),
  createHash('sha256').update(s).digest('hex'),
  createHash('sha1').update(s).digest('hex').toUpperCase(),
];

let h: Harness;
beforeEach(async () => {
  h = await makeHarness();
});
afterEach(async () => h.close());

function dumpDb(): string {
  const client = h.ctx.h.sqlite!.client;
  const out: string[] = [];
  for (const t of Object.values(sqliteSchema)) {
    const name = getTableName(t);
    for (const row of client.prepare(`SELECT * FROM "${name}"`).all()) {
      out.push(
        JSON.stringify(row, (_k, v) =>
          v && typeof v === 'object' && v.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : v,
        ),
      );
    }
  }
  return out.join('\n');
}

describe('secret leak invariants', () => {
  it('password, TOTP secret, master key and session id never reach logs or DB in plaintext', async () => {
    const c = h.client();
    await setupAdmin(h, c);
    await c.put('/api/v1/auth/password', { password: PASSWORD });
    const { secret } = (await c.post('/api/v1/auth/totp/enroll')).json();
    await c.post('/api/v1/auth/totp/verify', { code: await totpNow(secret) });
    await confirmBackup(h, c);
    await c.post('/api/v1/auth/logout');
    await c.post('/api/v1/auth/password/login', {
      handle: 'admin',
      password: 'wrong-password-xyz',
      totp: '000000',
    });
    await c.post('/api/v1/auth/password/login', {
      handle: 'admin',
      password: PASSWORD,
      totp: await totpNow(secret, 30),
    });
    const sid = c.cookies.get('hirz_sid')!;
    expect(sid).toBeTruthy();
    h.app.log.info(
      { password: PASSWORD, totp: '123456', secret, masterKey: 'x', token: sid },
      'redaction probe',
    );

    const logs = h.logs.join('\n');
    const db = dumpDb();
    const masterKey = toBase64Url(h.ctx.masterKey.key);
    const forbidden = [PASSWORD, 'wrong-password-xyz', ...hashes(PASSWORD), secret, masterKey, sid];
    for (const needle of forbidden) {
      expect(logs, `log leak`).not.toContain(needle);
      expect(db, `db leak`).not.toContain(needle);
    }
    expect(logs).toContain('redaction probe');
    expect(logs).toContain('[redacted]');
    // Sanity: the DB really holds the encrypted TOTP secret and an Argon2id hash.
    expect(db).toContain('$argon2id$');
  });

  it('master key is only returned by the one-time setup endpoint', async () => {
    const c = h.client();
    await setupAdmin(h, c);
    const masterKey = toBase64Url(h.ctx.masterKey.key);
    for (const url of ['/api/v1/setup/status', '/api/v1/me', '/api/v1/openapi.json']) {
      expect((await c.get(url)).body).not.toContain(masterKey);
    }
  });
});
