import { CryptoError, sodium } from './sodium.ts';
import { concatBytes, fromUtf8, utf8 } from './encoding.ts';

/** Ciphertext format version. Layout: [version(1) | nonce(24) | ciphertext+tag]. */
const V1 = 0x01;
const NONCE = 24;
export const KEY_BYTES = 32;

/** Additional authenticated data binds a ciphertext to where it is stored (PLAN §5.2). */
export interface AadContext {
  table: string;
  column: string;
  rowId: string;
}

export function aadBytes(ctx: AadContext): Uint8Array {
  for (const part of [ctx.table, ctx.column, ctx.rowId]) {
    if (part.includes('|')) throw new CryptoError('AAD parts must not contain "|"');
  }
  return utf8(`hirz:v1|${ctx.table}|${ctx.column}|${ctx.rowId}`);
}

function assertKey(key: Uint8Array): void {
  if (key.length !== KEY_BYTES) throw new CryptoError('invalid key length');
}

export async function encrypt(
  key: Uint8Array,
  plaintext: Uint8Array | string,
  aad: AadContext,
): Promise<Uint8Array> {
  assertKey(key);
  const s = await sodium();
  const nonce = s.randombytes_buf(NONCE);
  const pt = typeof plaintext === 'string' ? utf8(plaintext) : plaintext;
  const ct = s.crypto_aead_xchacha20poly1305_ietf_encrypt(pt, aadBytes(aad), null, nonce, key);
  return concatBytes(Uint8Array.of(V1), nonce, ct);
}

export async function decrypt(key: Uint8Array, blob: Uint8Array, aad: AadContext): Promise<Uint8Array> {
  assertKey(key);
  if (blob.length < 1 + NONCE + 16 || blob[0] !== V1) throw new CryptoError('unsupported ciphertext');
  const s = await sodium();
  try {
    return s.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      blob.subarray(1 + NONCE),
      aadBytes(aad),
      blob.subarray(1, 1 + NONCE),
      key,
    );
  } catch {
    // Never leak libsodium internals or inputs.
    throw new CryptoError('decryption failed');
  }
}

export async function decryptString(key: Uint8Array, blob: Uint8Array, aad: AadContext): Promise<string> {
  return fromUtf8(await decrypt(key, blob, aad));
}
