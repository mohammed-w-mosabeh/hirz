import { toHex, utf8 } from '@hirz/crypto';

/**
 * Pwned Passwords k-anonymity (PLAN §2.1, ADR 0012): only the first 5 hex chars of SHA-1 leave the
 * client; the suffix is matched locally against the returned range.
 */
export type RangeFetcher = (prefix: string) => Promise<string>;

export async function sha1Hex(password: string): Promise<string> {
  const d = await globalThis.crypto.subtle.digest('SHA-1', utf8(password).slice().buffer as ArrayBuffer);
  return toHex(new Uint8Array(d)).toUpperCase();
}

/** Parse "SUFFIX:COUNT" lines. Padding entries (count 0) are kept but never match a real count. */
export function parseRange(body: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of body.split(/\r?\n/)) {
    const m = /^([0-9A-F]{35}):(\d+)$/i.exec(line.trim());
    if (m) out.set(m[1]!.toUpperCase(), Number(m[2]));
  }
  return out;
}

/** Caches ranges per prefix for the duration of one import. */
export class PwnedChecker {
  private readonly fetchRange: RangeFetcher;
  private readonly cache = new Map<string, Promise<Map<string, number>>>();
  /** Prefixes sent, for the "what left your browser" summary. */
  readonly prefixesSent = new Set<string>();

  constructor(fetchRange: RangeFetcher) {
    this.fetchRange = fetchRange;
  }

  async count(password: string): Promise<number> {
    const hash = await sha1Hex(password);
    const prefix = hash.slice(0, 5);
    let range = this.cache.get(prefix);
    if (!range) {
      this.prefixesSent.add(prefix);
      range = this.fetchRange(prefix).then(parseRange);
      this.cache.set(prefix, range);
    }
    return (await range).get(hash.slice(5)) ?? 0;
  }
}
