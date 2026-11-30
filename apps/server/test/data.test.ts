import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateKey, wrapKey } from '@hirz/crypto';
import { newId } from '@hirz/db';
import { isLocalHost, selfAudit, type SelfAuditInput } from '../src/data/self-audit.ts';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Export, delete-everything and self-audit (ADR 0017). */

const NTFY_TOKEN = 'tk_marker_export_token_1234';
const WRAP = { kind: 'passphrase', credentialId: null, salt: 'A'.repeat(22), wrapped: 'B'.repeat(80) };

describe('self-audit (pure)', () => {
  const base: SelfAuditInput = {
    now: 100 * 86_400_000,
    publicUrl: 'https://hirz.example.com',
    masterKeySource: 'file',
    keyBackupConfirmed: true,
    dialect: 'sqlite',
    backupsConfigured: true,
    lastBackupAt: 100 * 86_400_000 - 3_600_000,
    lastBackupFailed: false,
    canRestoreTest: true,
    lastRestore: { at: 90 * 86_400_000, result: 'ok' },
    auditChainValid: true,
    demoMode: false,
    providersEnabled: 2,
    updateCheck: false,
  };
  const statusOf = (i: Partial<SelfAuditInput>) =>
    Object.fromEntries(selfAudit({ ...base, ...i }).map((c) => [c.key, c.status]));

  it('a well-run instance is all ok/info', () => {
    expect(Object.values(statusOf({})).every((s) => s === 'ok' || s === 'info')).toBe(true);
  });
  it('flags plain HTTP, unbacked keys, stale backups and failed restore tests', () => {
    expect(statusOf({ publicUrl: 'http://hirz.example.com' }).tls).toBe('fail');
    expect(statusOf({ publicUrl: 'http://192.168.1.5:8080' }).tls).toBe('warn');
    expect(statusOf({ keyBackupConfirmed: false }).master_key_backup).toBe('fail');
    expect(statusOf({ masterKeySource: 'data-dir' }).master_key_location).toBe('warn');
    expect(statusOf({ lastBackupAt: base.now - 5 * 86_400_000 }).backups).toBe('warn');
    expect(statusOf({ backupsConfigured: false }).backups).toBe('fail');
    expect(statusOf({ dialect: 'pg' }).backups).toBe('info');
    expect(statusOf({ lastRestore: { at: base.now, result: 'wrong_master_key' } }).restore_test).toBe('fail');
    expect(statusOf({ lastRestore: { at: base.now - 40 * 86_400_000, result: 'ok' } }).restore_test).toBe(
      'warn',
    );
    expect(statusOf({ auditChainValid: false }).audit_chain).toBe('fail');
    expect(statusOf({ demoMode: true }).demo_mode).toBe('warn');
  });
  it('every check/status the server can emit has en + ar text', () => {
    const variants: Partial<SelfAuditInput>[] = [
      {},
      { publicUrl: 'http://hirz.example.com' },
      { publicUrl: 'http://localhost:8080' },
      { keyBackupConfirmed: false, masterKeySource: 'data-dir', auditChainValid: false, demoMode: true },
      { backupsConfigured: false },
      { dialect: 'pg' },
      { lastBackupAt: null, canRestoreTest: false },
      { lastRestore: null },
      { lastRestore: { at: 0, result: 'decrypt_failed' } },
    ];
    for (const lang of ['en', 'ar']) {
      const cat = JSON.parse(
        readFileSync(new URL(`../../../packages/i18n/src/locales/${lang}.json`, import.meta.url), 'utf8'),
      );
      for (const v of variants)
        for (const c of selfAudit({ ...base, ...v })) {
          expect(cat.selfAudit.check[c.key]?.title, `${lang} ${c.key}`).toBeTruthy();
          expect(cat.selfAudit.check[c.key]?.[c.status], `${lang} ${c.key}.${c.status}`).toBeTruthy();
        }
    }
  });
  it('classifies local hosts', () => {
    for (const h of [
      'localhost',
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.0.10',
      'nas.local',
      'hirz.lan',
      '[::1]',
      'fd00::1',
    ])
      expect(isLocalHost(h), h).toBe(true);
    for (const h of ['hirz.example.com', '8.8.8.8', '172.32.0.1']) expect(isLocalHost(h), h).toBe(false);
  });
});

describe('export and delete', () => {
  let h: Harness;
  let c: Client;
  let userId: string;
  beforeEach(async () => {
    h = await makeHarness();
    ({ c, userId } = await completeSetup(h));
  });
  afterEach(async () => h.close());

  const stale = () => h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = NULL').run();
  const fresh = () => h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = ?').run(Date.now());

  async function seed() {
    await c.post('/api/v1/identities', { type: 'email', value: 'export@example.test' });
    const acc = (
      await c.post('/api/v1/accounts', { domain: 'export.test', notes: 'Marker export note' })
    ).json();
    await c.post('/api/v1/security-keys', {
      kind: 'hardware',
      label: 'Export key',
      location: 'Marker key drawer',
      accountIds: [acc.id],
    });
    await c.req('PUT', '/api/v1/checklist/backups', { state: 'done' });
    await c.post('/api/v1/me/client-secret/wraps', WRAP);
    await c.post('/api/v1/imports', {
      sourceType: 'chromium',
      via: 'web',
      skipped: 0,
      entries: [
        {
          domain: 'export.test',
          usernameBidx: 'u'.repeat(16),
          strength: 1,
          crackBucket: 'minutes',
          lengthBucket: '8to11',
          pwnedCount: 0,
          reuseGroup: null,
          urlInsecure: false,
          hasTotp: false,
          hasPasskey: false,
          pwModifiedAt: null,
        },
      ],
    });
    await h.ctx.providers.update('ntfy', { enabled: true }, 'test');
    await c.post('/api/v1/notifications/channels', {
      name: 'Phone',
      config: { type: 'ntfy', topic: 'export_topic', token: NTFY_TOKEN },
    });
  }

  it('export needs a fresh re-auth and contains the user’s data but no secrets', async () => {
    await seed();
    stale();
    expect((await c.get('/api/v1/me/export')).json().code).toBe('reauth_required');
    fresh();
    const res = await c.get('/api/v1/me/export');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="hirz-export-/);
    const data = res.json();
    expect(data.format).toBe('hirz-export-v1');
    expect(data.identities[0].value).toBe('export@example.test');
    expect(data.securityKeys[0]).toMatchObject({ label: 'Export key', location: 'Marker key drawer' });
    expect(data.securityKeys[0].accountIds).toHaveLength(1);
    expect(data.accounts.find((a: { domain: string }) => a.domain === 'export.test').notes).toBe(
      'Marker export note',
    );
    expect(data.vaultEntries).toHaveLength(1);
    expect(data.findings.some((f: { kind: string }) => f.kind === 'pw_weak')).toBe(true);
    expect(data.checklist.items.find((i: { key: string }) => i.key === 'backups').state).toBe('done');
    expect(data.notificationChannels[0].config).toEqual({
      type: 'ntfy',
      server: 'https://ntfy.sh',
      topic: 'export_topic',
    });
    const text = res.body;
    for (const forbidden of [NTFY_TOKEN, WRAP.wrapped, 'dekWrapped', 'csrf', 'hash_argon2id', 'publicKey'])
      expect(text, forbidden).not.toContain(forbidden);
    const audit = (await c.get('/api/v1/admin/audit')).json().entries as { action: string }[];
    expect(audit.some((e) => e.action === 'me.export')).toBe(true);
  });

  it('delete-data wipes everything the user made but keeps the login', async () => {
    await seed();
    fresh();
    expect((await c.post('/api/v1/me/delete-data', { confirm: 'wrong' })).json().code).toBe('validation');
    expect((await c.post('/api/v1/me/delete-data', { confirm: 'admin' })).statusCode).toBe(204);
    const client = h.ctx.h.sqlite!.client;
    for (const t of [
      'identities',
      'accounts',
      'security_keys',
      'key_enrollments',
      'recovery_drills',
      'vault_imports',
      'vault_entries',
      'client_secret_wraps',
      'tasks',
      'checklist_progress',
    ])
      expect((client.prepare(`SELECT count(*) n FROM ${t}`).get() as { n: number }).n, t).toBe(0);
    for (const t of ['findings', 'notification_channels', 'score_snapshots'])
      expect(
        (client.prepare(`SELECT count(*) n FROM ${t} WHERE owner_id = ?`).get(userId) as { n: number }).n,
        t,
      ).toBe(0);
    expect((await c.get('/api/v1/me')).statusCode).toBe(200);
  });

  it('the last admin can’t delete their account; a member can', async () => {
    fresh();
    expect((await c.req('DELETE', '/api/v1/me', { confirm: 'admin' })).json().code).toBe('conflict');

    const id = newId('usr');
    await h.ctx.users.insert({
      id,
      handle: 'member',
      displayName: 'Member',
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
    const m = h.client();
    m.cookies.set('hirz_sid', sid);
    m.csrf = row.csrfToken;
    await m.post('/api/v1/accounts', { domain: 'member.test' });
    expect((await m.req('DELETE', '/api/v1/me', { confirm: 'member' })).statusCode).toBe(204);
    expect(await h.ctx.users.byId(id)).toBeUndefined();
    expect((await m.get('/api/v1/me')).statusCode).toBe(401);
    expect((h.ctx.h.sqlite!.client.prepare('SELECT count(*) n FROM accounts').get() as { n: number }).n).toBe(
      0,
    );
  });
});
