import { decrypt, encrypt, KEY_BYTES } from './aead.ts';
import { CryptoError } from './sodium.ts';
import { constantTimeEqual, hkdf, randomBytes } from './primitives.ts';
import { utf8 } from './encoding.ts';

/** Sub-keys derived from HIRZ_MASTER_KEY (ADR 0003). */
export interface ServerKeys {
  /** Key Encryption Key: wraps per-user DEKs. */
  kek: Uint8Array;
  /** Blind-index key: HMAC for lookups/dedup. Separate from the KEK. */
  bidx: Uint8Array;
  /** Instance settings key: encrypts admin-managed secrets such as provider API keys (ADR 0009). */
  settings: Uint8Array;
}

export const MASTER_KEY_BYTES = 32;

export async function deriveServerKeys(masterKey: Uint8Array): Promise<ServerKeys> {
  if (masterKey.length !== MASTER_KEY_BYTES) throw new CryptoError('master key must be 32 bytes');
  return {
    kek: await hkdf(masterKey, 'hirz-kek-v1'),
    bidx: await hkdf(masterKey, 'hirz-bidx-v1'),
    settings: await hkdf(masterKey, 'hirz-settings-v1'),
  };
}

export async function generateKey(): Promise<Uint8Array> {
  return randomBytes(KEY_BYTES);
}

/** Wrap a DEK under the KEK, bound to its owner (e.g. users.dek_wrapped for user id). */
export async function wrapKey(kek: Uint8Array, dek: Uint8Array, owner: { table: string; rowId: string }) {
  if (dek.length !== KEY_BYTES) throw new CryptoError('invalid key length');
  return encrypt(kek, dek, { table: owner.table, column: 'dek_wrapped', rowId: owner.rowId });
}

export async function unwrapKey(
  kek: Uint8Array,
  wrapped: Uint8Array,
  owner: { table: string; rowId: string },
) {
  const dek = await decrypt(kek, wrapped, { table: owner.table, column: 'dek_wrapped', rowId: owner.rowId });
  if (dek.length !== KEY_BYTES) throw new CryptoError('invalid key length');
  return dek;
}

const KCV_CTX = { table: 'app_meta', column: 'kek_check', rowId: 'kek' };
const KCV_PLAINTEXT = utf8('hirz-key-check-v1');

/** Encrypted constant stored at first boot; lets a wrong master key fail loudly at boot. */
export async function makeKeyCheck(kek: Uint8Array): Promise<Uint8Array> {
  return encrypt(kek, KCV_PLAINTEXT, KCV_CTX);
}

export async function verifyKeyCheck(kek: Uint8Array, check: Uint8Array): Promise<boolean> {
  try {
    return await constantTimeEqual(await decrypt(kek, check, KCV_CTX), KCV_PLAINTEXT);
  } catch {
    return false;
  }
}
