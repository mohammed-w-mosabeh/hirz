import { hkdf } from './primitives.ts';
import { sodium } from './sodium.ts';
import { utf8 } from './encoding.ts';

/** Ed25519 key pair for signing agent configuration (ADR 0024). */
export interface SigningKeyPair {
  publicKey: Uint8Array;
  /** libsodium secret key (seed || public key, 64 bytes). */
  secretKey: Uint8Array;
}

/** Deterministic from the master key: HKDF(master, "hirz-agent-sign-v1") is the Ed25519 seed. */
export async function agentSigningKeyPair(masterKey: Uint8Array): Promise<SigningKeyPair> {
  const s = await sodium();
  const seed = await hkdf(masterKey, 'hirz-agent-sign-v1', s.crypto_sign_SEEDBYTES);
  const kp = s.crypto_sign_seed_keypair(seed);
  seed.fill(0);
  return { publicKey: kp.publicKey, secretKey: kp.privateKey };
}

/** Detached Ed25519 signature over a UTF-8 string. */
export async function signDetached(secretKey: Uint8Array, message: string): Promise<Uint8Array> {
  return (await sodium()).crypto_sign_detached(utf8(message), secretKey);
}

export async function verifyDetached(
  publicKey: Uint8Array,
  message: string,
  sig: Uint8Array,
): Promise<boolean> {
  try {
    return (await sodium()).crypto_sign_verify_detached(sig, utf8(message), publicKey);
  } catch {
    return false;
  }
}
