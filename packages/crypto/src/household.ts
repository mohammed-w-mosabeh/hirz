import { CS_BYTES } from './client-secret.ts';
import { fromBase64Url, toBase64Url, toHex } from './encoding.ts';
import { hkdf, sha256 } from './primitives.ts';
import { CryptoError, sodium } from './sodium.ts';

/**
 * Household Reuse Key distribution (PLAN §5.1, ADR 0019). Client-side only: the Client Secret, the
 * box secret key and the HRK never leave the browser worker / CLI process.
 */
export const HRK_BYTES = 32;
/** base64url lengths: 32-byte public key, sealed box of a 32-byte HRK (+48 bytes overhead). */
export const BOX_PUBLIC_KEY_CHARS = 43;
export const SEALED_HRK_CHARS = 107;

export interface BoxKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

/** X25519 key pair from the CS: seed = HKDF(CS, "hirz-household-box-v1"). Deterministic per user. */
export async function householdBoxKeyPair(cs: Uint8Array): Promise<BoxKeyPair> {
  if (cs.length !== CS_BYTES) throw new CryptoError('invalid client secret');
  const s = await sodium();
  const seed = await hkdf(cs, 'hirz-household-box-v1', s.crypto_box_SEEDBYTES);
  try {
    const kp = s.crypto_box_seed_keypair(seed);
    return { publicKey: kp.publicKey, secretKey: kp.privateKey };
  } finally {
    s.memzero(seed);
  }
}

export async function newHrk(): Promise<Uint8Array> {
  return (await sodium()).randombytes_buf(HRK_BYTES);
}

/** crypto_box_seal(HRK, member public key) → base64url. Anyone can seal; only the member can open. */
export async function sealHrk(hrk: Uint8Array, publicKey: string): Promise<string> {
  if (hrk.length !== HRK_BYTES) throw new CryptoError('invalid HRK');
  const pk = fromBase64Url(publicKey);
  const s = await sodium();
  if (pk.length !== s.crypto_box_PUBLICKEYBYTES) throw new CryptoError('invalid public key');
  return toBase64Url(s.crypto_box_seal(hrk, pk));
}

/** Throws CryptoError('wrong_secret') when the box wasn't sealed to this key pair. */
export async function openHrk(sealed: string, kp: BoxKeyPair): Promise<Uint8Array> {
  const s = await sodium();
  let hrk: Uint8Array;
  try {
    hrk = s.crypto_box_seal_open(fromBase64Url(sealed), kp.publicKey, kp.secretKey);
  } catch {
    throw new CryptoError('wrong_secret');
  }
  if (hrk.length !== HRK_BYTES) throw new CryptoError('invalid HRK');
  return hrk;
}

/** Household reuse key = HKDF(HRK, "hirz-household-reuse-v1"); tags use it like the personal key. */
export async function householdReuseKey(hrk: Uint8Array): Promise<Uint8Array> {
  if (hrk.length !== HRK_BYTES) throw new CryptoError('invalid HRK');
  return hkdf(hrk, 'hirz-household-reuse-v1');
}

/** Short fingerprint for out-of-band comparison: first 10 bytes of SHA-256(pk), 5 groups of 4 hex. */
export async function keyFingerprint(publicKey: string): Promise<string> {
  const hex = toHex((await sha256(fromBase64Url(publicKey))).subarray(0, 10)).toUpperCase();
  return hex.match(/.{4}/g)!.join(' ');
}
