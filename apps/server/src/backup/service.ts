import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desc, eq } from 'drizzle-orm';
import { deriveServerKeys, fromBase64Url, verifyKeyCheck } from '@hirz/crypto';
import { newId, openDatabase, type HirzDb, type sqliteSchema } from '@hirz/db';
import type { HirzConfig } from '@hirz/shared';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import { resolveMasterKey } from '../keys.ts';
import { META } from '../repos/meta.ts';
import {
  BackupError,
  canDecrypt,
  decrypt,
  encrypt,
  pack,
  sha256,
  unpack,
  type AgeKeys,
  type Manifest,
} from './format.ts';

export type BackupRow = typeof sqliteSchema.backups.$inferSelect;
export const JOB_BACKUP = 'backup';
export const JOB_RESTORE_TEST = 'restore-test';
export const APP_VERSION = '0.1.0-dev';
const DAY = 86_400_000;
const FILE_RE = /^hirz-\d{8}T\d{6}Z(-\d+)?\.hirzbak\.age$/;

const tmpFile = (tag: string) =>
  join(tmpdir(), `hirz-${tag}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
const stamp = (ms: number) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');

/**
 * Verify a decrypted backup end to end: container checksum, SQLite integrity, and that its key check
 * value belongs to `kek` (the running master key). Returns the manifest.
 */
export async function verifyPayload(
  payload: Uint8Array,
  kek: Uint8Array,
): Promise<{ manifest: Manifest; db: Uint8Array }> {
  const { manifest, db } = unpack(payload);
  const path = tmpFile('verify');
  writeFileSync(path, db, { mode: 0o600 });
  const h = openDatabase({ dialect: 'sqlite', path });
  try {
    const client = h.sqlite!.client;
    const integrity = client.prepare('PRAGMA integrity_check').pluck().get();
    if (integrity !== 'ok') throw new BackupError('integrity_failed');
    const kcv = client.prepare('SELECT value FROM app_meta WHERE key = ?').pluck().get(META.kekCheck) as
      string | undefined;
    if (!kcv || kcv !== manifest.kcv) throw new BackupError('kcv_mismatch');
    if (!(await verifyKeyCheck(kek, fromBase64Url(kcv)))) throw new BackupError('wrong_master_key');
    return { manifest, db };
  } finally {
    await h.close();
    rmSync(path, { force: true });
  }
}

/** Encrypted SQLite backups, rotation and restore tests (ADR 0017). */
export class BackupService {
  private readonly h: HirzDb;
  private readonly config: HirzConfig;
  private readonly kek: Uint8Array;
  private readonly scryptLogN: number | undefined;
  constructor(h: HirzDb, config: HirzConfig, kek: Uint8Array, opts: { scryptLogN?: number } = {}) {
    this.h = h;
    this.config = config;
    this.kek = kek;
    this.scryptLogN = opts.scryptLogN;
  }

  get configured(): boolean {
    return this.h.dialect === 'sqlite' && !!this.config.backup;
  }
  private get keys(): AgeKeys {
    return { ...this.config.backup, scryptLogN: this.scryptLogN };
  }
  get canTest(): boolean {
    return this.configured && canDecrypt(this.keys);
  }

  async list(limit = 50): Promise<BackupRow[]> {
    const t = this.h.t.backups;
    return this.h.db.select().from(t).orderBy(desc(t.startedAt)).limit(limit);
  }

  private async update(id: string, patch: Partial<BackupRow>) {
    await this.h.db.update(this.h.t.backups).set(patch).where(eq(this.h.t.backups.id, id));
  }

  /** Take one encrypted snapshot. */
  async run(now = Date.now()): Promise<BackupRow> {
    if (!this.configured)
      throw new BackupError(this.h.dialect === 'pg' ? 'unsupported_dialect' : 'not_configured');
    const { dir, keep } = this.config.backup!;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    let name = `hirz-${stamp(now)}.hirzbak.age`;
    for (let i = 1; existsSync(join(dir, name)); i++) name = `hirz-${stamp(now)}-${i}.hirzbak.age`;
    const row: BackupRow = {
      id: newId('bak'),
      startedAt: now,
      finishedAt: null,
      target: name,
      size: null,
      status: 'running',
      checksum: null,
      error: null,
      restoreTestedAt: null,
      restoreResult: null,
    };
    await this.h.db.insert(this.h.t.backups).values(row);
    const tmp = tmpFile('snap');
    try {
      const client = this.h.sqlite!.client;
      await client.backup(tmp);
      const db = readFileSync(tmp);
      const kcv = client
        .prepare('SELECT value FROM app_meta WHERE key = ?')
        .pluck()
        .get(META.kekCheck) as string;
      const migrations = client.prepare('SELECT count(*) FROM __drizzle_migrations').pluck().get() as number;
      const manifest: Manifest = {
        format: 1,
        app: 'hirz',
        version: APP_VERSION,
        createdAt: now,
        dialect: 'sqlite',
        migrations,
        kcv,
        dbBytes: db.length,
        dbSha256: sha256(db),
      };
      const file = await encrypt(this.keys, pack(manifest, db));
      writeFileSync(join(dir, name), file, { mode: 0o600 });
      chmodSync(join(dir, name), 0o600);
      const done = {
        finishedAt: Date.now(),
        size: file.length,
        status: 'ok' as const,
        checksum: sha256(file),
      };
      await this.update(row.id, done);
      await this.rotate(keep);
      return { ...row, ...done };
    } catch (e) {
      const code = e instanceof BackupError ? e.code : 'internal';
      await this.update(row.id, { finishedAt: Date.now(), status: 'failed', error: code });
      throw e instanceof BackupError ? e : new BackupError(code);
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  /** Keep the newest `keep` successful backups; delete older files (only our own file names). */
  private async rotate(keep: number) {
    const ok = (await this.list(1000)).filter((b) => b.status === 'ok');
    for (const old of ok.slice(keep)) {
      if (FILE_RE.test(old.target)) rmSync(join(this.config.backup!.dir, old.target), { force: true });
      await this.h.db.delete(this.h.t.backups).where(eq(this.h.t.backups.id, old.id));
    }
  }

  /** Decrypt and verify the latest successful backup against the running master key. */
  async restoreTest(now = Date.now()): Promise<{ backupId: string | null; result: string }> {
    const latest = (await this.list(1000)).find((b) => b.status === 'ok');
    if (!latest) return { backupId: null, result: 'no_backup' };
    let result = 'ok';
    try {
      const file = readFileSync(join(this.config.backup!.dir, latest.target));
      if (latest.checksum && sha256(file) !== latest.checksum) throw new BackupError('file_changed');
      await verifyPayload(await decrypt(this.keys, file), this.kek);
    } catch (e) {
      result =
        e instanceof BackupError
          ? e.code
          : (e as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'file_missing'
            : 'internal';
    }
    await this.update(latest.id, { restoreTestedAt: now, restoreResult: result });
    return { backupId: latest.id, result };
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_BACKUP]: async () => {
      if (!this.configured) return;
      const first = (await this.list(1)).length === 0;
      await this.run();
      if (first && this.canTest) await this.restoreTest();
    },
    [JOB_RESTORE_TEST]: async () => {
      if (this.canTest) await this.restoreTest();
    },
  };

  /** Daily backup at 03:00 UTC; monthly restore test on the 1st at 04:00 UTC. */
  readonly schedules: Schedule[] = [
    async (now) => {
      if (!this.configured) return [];
      const start = Math.floor(now / DAY) * DAY;
      const day = new Date(now).toISOString().slice(0, 10);
      const jobs = [
        { kind: JOB_BACKUP, payload: {}, dedupeKey: `${JOB_BACKUP}:${day}`, runAt: start + 3 * 3_600_000 },
      ];
      if (this.canTest)
        jobs.push({
          kind: JOB_RESTORE_TEST,
          payload: {},
          dedupeKey: `${JOB_RESTORE_TEST}:${day.slice(0, 7)}`,
          runAt: start + 4 * 3_600_000,
        });
      return jobs;
    },
  ];
}

/**
 * Offline restore (`main.ts restore <file>`): verify against the configured master key, move the
 * current database aside and put the backup in place. The server must be stopped.
 */
export async function restoreFromFile(
  config: HirzConfig,
  file: string,
  keys: AgeKeys = config.backup ?? {},
): Promise<{ restored: string; previous: string | null; manifest: Manifest }> {
  if (config.db.dialect !== 'sqlite') throw new BackupError('unsupported_dialect');
  const master = await resolveMasterKey(config);
  const { kek } = await deriveServerKeys(master.key);
  const { manifest, db } = await verifyPayload(await decrypt(keys, readFileSync(file)), kek);
  const target = config.db.path;
  let previous: string | null = null;
  if (existsSync(target)) {
    const dir = config.backup?.dir ?? join(config.dataDir, 'backups');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    previous = join(dir, `pre-restore-${stamp(Date.now())}.sqlite`);
    renameSync(target, previous);
    // Keep the WAL with the old copy so it stays complete (un-checkpointed writes live there).
    for (const ext of ['-wal', '-shm'])
      if (existsSync(`${target}${ext}`)) renameSync(`${target}${ext}`, `${previous}${ext}`);
  }
  writeFileSync(target, db, { mode: 0o600 });
  return { restored: target, previous, manifest };
}
