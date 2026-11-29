import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Decrypter, Encrypter } from 'age-encryption';

/** Backup container and age encryption (ADR 0017). Pure apart from reading key files. */

export const MAGIC = 'HIRZBAK1\n';

export interface Manifest {
  format: 1;
  app: 'hirz';
  version: string;
  createdAt: number;
  dialect: 'sqlite';
  migrations: number;
  /** Key check value from app_meta: proves which master key the data belongs to. */
  kcv: string;
  dbBytes: number;
  dbSha256: string;
}

export class BackupError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`backup ${code}`);
    this.name = 'BackupError';
    this.code = code;
  }
}

export const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export function pack(manifest: Manifest, db: Uint8Array): Uint8Array {
  const head = Buffer.from(`${MAGIC}${JSON.stringify(manifest)}\n`, 'utf8');
  return Buffer.concat([head, db]);
}

export function unpack(payload: Uint8Array): { manifest: Manifest; db: Uint8Array } {
  const buf = Buffer.from(payload);
  if (buf.subarray(0, MAGIC.length).toString('utf8') !== MAGIC) throw new BackupError('bad_magic');
  const nl = buf.indexOf(0x0a, MAGIC.length);
  if (nl < 0 || nl - MAGIC.length > 64 * 1024) throw new BackupError('bad_manifest');
  let manifest: Manifest;
  try {
    manifest = JSON.parse(buf.subarray(MAGIC.length, nl).toString('utf8')) as Manifest;
  } catch {
    throw new BackupError('bad_manifest');
  }
  if (manifest.format !== 1 || manifest.app !== 'hirz' || manifest.dialect !== 'sqlite')
    throw new BackupError('unsupported_format');
  const db = buf.subarray(nl + 1);
  if (db.length !== manifest.dbBytes || sha256(db) !== manifest.dbSha256)
    throw new BackupError('checksum_mismatch');
  return { manifest, db };
}

export interface AgeKeys {
  passphrase?: string;
  passphraseFile?: string;
  recipient?: string;
  identityFile?: string;
  /** scrypt log2(N) for passphrase mode; tests lower it. */
  scryptLogN?: number;
}

const passphraseOf = (k: AgeKeys) =>
  k.passphrase ??
  (k.passphraseFile ? readFileSync(k.passphraseFile, 'utf8').replace(/\r?\n$/, '') : undefined);

export async function encrypt(keys: AgeKeys, payload: Uint8Array): Promise<Uint8Array> {
  const e = new Encrypter();
  const pass = passphraseOf(keys);
  if (pass) {
    if (pass.length < 12) throw new BackupError('passphrase_too_short');
    e.setPassphrase(pass);
    if (keys.scryptLogN) e.setScryptWorkFactor(keys.scryptLogN);
  } else if (keys.recipient) e.addRecipient(keys.recipient);
  else throw new BackupError('not_configured');
  return e.encrypt(payload);
}

/** True when the server holds what it needs to decrypt (restore tests). */
export const canDecrypt = (keys: AgeKeys) => !!(keys.passphrase || keys.passphraseFile || keys.identityFile);

export async function decrypt(keys: AgeKeys, file: Uint8Array): Promise<Uint8Array> {
  const d = new Decrypter();
  const pass = passphraseOf(keys);
  if (pass) d.addPassphrase(pass);
  if (keys.identityFile) {
    for (const line of readFileSync(keys.identityFile, 'utf8').split(/\r?\n/))
      if (line.startsWith('AGE-SECRET-KEY-')) d.addIdentity(line.trim());
  }
  if (!pass && !keys.identityFile) throw new BackupError('not_decryptable');
  try {
    return await d.decrypt(file);
  } catch {
    throw new BackupError('decrypt_failed');
  }
}
