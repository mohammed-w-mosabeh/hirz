import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateX25519Identity, identityToRecipient } from 'age-encryption';
import { afterEach, describe, expect, it } from 'vitest';
import { generateKey, toBase64Url } from '@hirz/crypto';
import type { BackupList } from '@hirz/shared';
import { createContext } from '../src/context.ts';
import { decrypt, pack, unpack, type Manifest } from '../src/backup/format.ts';
import { restoreFromFile } from '../src/backup/service.ts';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/** Encrypted backups and restore (ADR 0017). Low scrypt cost for speed. */

const PASS = 'correct horse battery staple backup';
let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const harness = (env: Record<string, string> = {}) =>
  makeHarness({ HIRZ_BACKUP_PASSPHRASE: PASS, ...env }, { scryptLogN: 10 });

describe('container format', () => {
  it('round-trips and rejects tampering', () => {
    const db = new Uint8Array([1, 2, 3, 4]);
    const m: Manifest = {
      format: 1,
      app: 'hirz',
      version: 't',
      createdAt: 1,
      dialect: 'sqlite',
      migrations: 1,
      kcv: 'k',
      dbBytes: 4,
      dbSha256: '9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a',
    };
    expect(unpack(pack(m, db)).db).toEqual(Buffer.from(db));
    const bad = Buffer.from(pack(m, db));
    bad[bad.length - 1] = 9;
    expect(() => unpack(bad)).toThrow(/checksum_mismatch/);
    expect(() => unpack(Buffer.from('nope'))).toThrow(/bad_magic/);
  });
});

describe('backups', () => {
  it('backup + restore round-trip brings deleted data back (Phase 1 done-when)', async () => {
    h = await harness();
    const { c } = await completeSetup(h);
    await c.post('/api/v1/identities', { type: 'email', value: 'keep@example.test' });
    const acc = (await c.post('/api/v1/accounts', { domain: 'restored.test', notes: 'Marker note' })).json();
    const row = await h.ctx.backups.run();
    expect(row).toMatchObject({ status: 'ok' });
    const file = join(h.ctx.config.backup!.dir, row.target);
    // The file is age (standard header) and doesn't leak the database in clear.
    const raw = readFileSync(file);
    expect(raw.subarray(0, 22).toString()).toBe('age-encryption.org/v1\n');
    expect(raw.includes(Buffer.from('restored.test'))).toBe(false);
    expect(raw.includes(Buffer.from('SQLite format 3'))).toBe(false);

    expect(await h.ctx.backups.restoreTest()).toEqual({ backupId: row.id, result: 'ok' });

    // Data loss after the backup…
    await c.req('DELETE', `/api/v1/accounts/${acc.id}`);
    expect((await c.get('/api/v1/accounts')).json().accounts).toEqual([]);
    const config = h.ctx.config;
    await h.close();
    h = undefined;

    // …then restore with the server stopped.
    const r = await restoreFromFile(config, file, { passphrase: PASS });
    expect(r.previous).toMatch(/pre-restore-/);
    const ctx = await createContext(config);
    try {
      const user = (await ctx.users.firstAdmin())!;
      const accounts = await ctx.accounts.forUser(user.id);
      expect(accounts.map((a) => a.domain)).toEqual(['restored.test']);
      expect((await ctx.accountService.list(user)).accounts[0]!.notes).toBe('Marker note');
      expect((await ctx.identities.forUser(user.id)).length).toBe(1);
    } finally {
      await ctx.close();
    }
  });

  it('a backup only restores with the master key it was made under', async () => {
    h = await harness();
    await completeSetup(h);
    const row = await h.ctx.backups.run();
    const file = join(h.ctx.config.backup!.dir, row.target);
    const other = { ...h.ctx.config, masterKey: toBase64Url(await generateKey()), masterKeyFile: undefined };
    await expect(restoreFromFile(other, file, { passphrase: PASS })).rejects.toThrow(/wrong_master_key/);
    await expect(restoreFromFile(h.ctx.config, file, { passphrase: 'not the passphrase!' })).rejects.toThrow(
      /decrypt_failed/,
    );
  });

  it('detects a changed or missing backup file in the restore test; rotates by count', async () => {
    h = await harness({ HIRZ_BACKUP_KEEP: '2' });
    await completeSetup(h);
    const rows = [];
    for (let i = 0; i < 3; i++) rows.push(await h.ctx.backups.run(Date.now() + i * 1000));
    const dir = h.ctx.config.backup!.dir;
    expect(
      readdirSync(dir)
        .filter((f) => f.endsWith('.age'))
        .sort(),
    ).toEqual(
      rows
        .slice(1)
        .map((r) => r.target)
        .sort(),
    );
    expect((await h.ctx.backups.list()).length).toBe(2);
    writeFileSync(join(dir, rows[2]!.target), 'garbage');
    expect((await h.ctx.backups.restoreTest()).result).toBe('file_changed');
  });

  it('recipient mode: encrypted to age1…, testable only with an identity file', async () => {
    const identity = await generateX25519Identity();
    const recipient = await identityToRecipient(identity);
    h = await makeHarness({ HIRZ_BACKUP_RECIPIENT: recipient });
    await completeSetup(h);
    expect(h.ctx.backups.canTest).toBe(false);
    const row = await h.ctx.backups.run();
    const file = readFileSync(join(h.ctx.config.backup!.dir, row.target));
    const idFile = join(mkdtempSync(join(tmpdir(), 'hirz-id-')), 'key.txt');
    writeFileSync(idFile, `# test\n${identity}\n`);
    const payload = await decrypt({ identityFile: idFile }, file);
    expect(unpack(payload).manifest.app).toBe('hirz');
    await expect(decrypt({}, file)).rejects.toThrow(/not_decryptable/);
  });

  it('admin API, jobs and self-audit reflect backup state', async () => {
    h = await harness();
    const { c } = await completeSetup(h);
    let list = (await c.get('/api/v1/admin/backups')).json() as BackupList;
    expect(list).toMatchObject({ configured: true, canTest: true, dialect: 'sqlite', backups: [] });
    let audit = (await c.get('/api/v1/admin/self-audit')).json();
    const status = (k: string) => audit.checks.find((x: { key: string }) => x.key === k)?.status;
    expect(status('backups')).toBe('warn');
    expect(status('restore_test')).toBe('warn');

    const plan = (await Promise.all(h.ctx.backups.schedules.map((s) => s(Date.now())))).flat();
    expect(plan.map((p) => p.kind).sort()).toEqual(['backup', 'restore-test']);
    await h.ctx.backups.handlers.backup!({} as never); // first backup also runs a restore test
    list = (await c.get('/api/v1/admin/backups')).json();
    expect(list.backups[0]).toMatchObject({ status: 'ok', restoreResult: 'ok' });
    expect(JSON.stringify(list)).not.toContain('checksum');
    audit = (await c.get('/api/v1/admin/self-audit')).json();
    expect(status('backups')).toBe('ok');
    expect(status('restore_test')).toBe('ok');
    expect((await c.post('/api/v1/admin/backups/restore-test')).json().result).toBe('ok');
    expect((await c.post('/api/v1/admin/backups/run')).statusCode).toBe(201);
  });

  it('is off without configuration', async () => {
    h = await makeHarness();
    const { c } = await completeSetup(h);
    expect(h.ctx.backups.configured).toBe(false);
    expect((await c.post('/api/v1/admin/backups/run')).json().code).toBe('conflict');
    const audit = (await c.get('/api/v1/admin/self-audit')).json();
    expect(audit.checks.find((x: { key: string }) => x.key === 'backups').status).toBe('fail');
  });
});
