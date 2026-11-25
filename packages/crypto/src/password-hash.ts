import { sodium } from './sodium.ts';
import { utf8 } from './encoding.ts';

/**
 * Server-side hashing for the fallback login password: Argon2id, 64 MiB / t=3 (above OWASP minimums,
 * still comfortable on a Raspberry Pi 4).
 */
const OPS = 3;
const MEM = 64 * 1024 * 1024;

export async function hashPassword(password: string): Promise<string> {
  const s = await sodium();
  return s.crypto_pwhash_str(utf8(password.normalize('NFKC')), OPS, MEM);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  const s = await sodium();
  try {
    return s.crypto_pwhash_str_verify(hash, utf8(password.normalize('NFKC')));
  } catch {
    return false;
  }
}
