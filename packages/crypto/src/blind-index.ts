import { concatBytes, toBase64Url, utf8 } from './encoding.ts';
import { hmacSha256 } from './primitives.ts';

/**
 * Deterministic, domain-separated lookup token for an encrypted value.
 * `purpose` separates indexes (e.g. "identity.email") so equal values in different columns don't match.
 */
export async function blindIndex(bidxKey: Uint8Array, purpose: string, value: string): Promise<string> {
  const normalized = value.normalize('NFKC').trim().toLowerCase();
  const mac = await hmacSha256(bidxKey, concatBytes(utf8(purpose), Uint8Array.of(0), utf8(normalized)));
  return toBase64Url(mac);
}
