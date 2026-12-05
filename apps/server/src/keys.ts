import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fromBase64Any, MASTER_KEY_BYTES, randomBytes, toBase64Url } from '@hirz/crypto';
import type { HirzConfig } from '@hirz/shared';

export interface MasterKey {
  key: Uint8Array;
  /** True when Hirz generated the key into the data dir (it must then be backed up by the admin). */
  generatedFile?: string;
  source: 'env' | 'file' | 'data-dir';
}

function decode(raw: string, where: string): Uint8Array {
  let key: Uint8Array;
  try {
    key = fromBase64Any(raw.trim());
  } catch {
    throw new Error(`${where}: master key is not valid base64`);
  }
  if (key.length !== MASTER_KEY_BYTES) throw new Error(`${where}: master key must decode to 32 bytes`);
  return key;
}

/** Resolve HIRZ_MASTER_KEY → HIRZ_MASTER_KEY_FILE → $DATA_DIR/master.key, generating it if absent (ADR 0003). */
export async function resolveMasterKey(config: HirzConfig): Promise<MasterKey> {
  if (config.masterKey) return { key: decode(config.masterKey, 'HIRZ_MASTER_KEY'), source: 'env' };
  if (config.masterKeyFile) {
    let raw: string;
    try {
      raw = readFileSync(config.masterKeyFile, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT')
        throw new Error('HIRZ_MASTER_KEY_FILE: file does not exist', { cause: e });
      throw e;
    }
    return { key: decode(raw, 'HIRZ_MASTER_KEY_FILE'), source: 'file' };
  }
  const path = join(config.dataDir, 'master.key');
  let existing: string | undefined;
  try {
    existing = readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  if (existing !== undefined) return { key: decode(existing, path), generatedFile: path, source: 'data-dir' };
  mkdirSync(dirname(path), { recursive: true });
  const key = await randomBytes(MASTER_KEY_BYTES);
  writeFileSync(path, `${toBase64Url(key)}\n`, { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
  return { key, generatedFile: path, source: 'data-dir' };
}
