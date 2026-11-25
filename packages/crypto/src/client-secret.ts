import { CryptoError, sodium } from './sodium.ts';
import { hkdf, hmacSha256 } from './primitives.ts';
import { toBase64Url, utf8 } from './encoding.ts';

/** Argon2id parameters for the analysis passphrase (PLAN §5.1, ADR 0004). */
export const CS_ARGON2 = { memBytes: 64 * 1024 * 1024, ops: 3, saltBytes: 16, outBytes: 32 } as const;
export const CS_BYTES = 32;

/** Accept a WebAuthn PRF result as the Client Secret. */
export function clientSecretFromPrf(prfOutput: Uint8Array): Uint8Array {
  if (prfOutput.length !== CS_BYTES) throw new CryptoError('PRF output must be 32 bytes');
  return prfOutput.slice();
}

/**
 * Derive the Client Secret from the analysis passphrase. libsodium's Argon2id is p=1, matching PLAN.
 * Runs client-side only (browser worker / CLI).
 */
export async function clientSecretFromPassphrase(passphrase: string, salt: Uint8Array): Promise<Uint8Array> {
  if (salt.length !== CS_ARGON2.saltBytes) throw new CryptoError('salt must be 16 bytes');
  if (passphrase.length === 0) throw new CryptoError('empty passphrase');
  const s = await sodium();
  return s.crypto_pwhash(
    CS_ARGON2.outBytes,
    utf8(passphrase.normalize('NFKC')),
    salt,
    CS_ARGON2.ops,
    CS_ARGON2.memBytes,
    s.crypto_pwhash_ALG_ARGON2ID13,
  );
}

export async function personalReuseKey(cs: Uint8Array): Promise<Uint8Array> {
  if (cs.length !== CS_BYTES) throw new CryptoError('invalid client secret');
  return hkdf(cs, 'hirz-reuse-v1');
}

/** Reuse tag: HMAC-SHA256(key, password) truncated to 96 bits (PLAN §5.1). */
export async function reuseTag(reuseKey: Uint8Array, password: string): Promise<string> {
  const mac = await hmacSha256(reuseKey, utf8(password));
  return toBase64Url(mac.subarray(0, 12));
}
