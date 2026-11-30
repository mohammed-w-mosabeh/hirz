import { parse as parseDomain } from 'tldts';
import type { VaultItem } from '@hirz/importers';
import type { DerivedEntry } from '@hirz/shared';
import { lengthBucket } from './buckets.ts';
import { reuseTag } from '@hirz/crypto';
import { passwordReuseTag, usernameIndex, type AnalysisKeys } from './keys.ts';
import { PwnedChecker, type RangeFetcher } from './pwned.ts';
import { strength } from './strength.ts';

export * from './buckets.ts';
export * from './keys.ts';
export * from './pwned.ts';
export { strength, ARABIC_TRANSLITERATIONS } from './strength.ts';

/** Registrable domain (eTLD+1) of a URL or hostname via the Public Suffix List; null for IPs/invalid. */
export function registrableDomain(url: string): string | null {
  const r = parseDomain(url, { allowPrivateDomains: false });
  if (r.isIp || !r.domain || !r.isIcann) return null;
  return r.domain.toLowerCase();
}

export interface AnalyzeOptions {
  keys: AnalysisKeys;
  /** Pwned Passwords range fetcher (server proxy). Omit to skip the check (pwnedCount = null). */
  fetchRange?: RangeFetcher;
  onProgress?: (done: number, total: number) => void;
}

export interface AnalyzeResult {
  entries: DerivedEntry[];
  /** 5-char SHA-1 prefixes that were sent (shown to the user). */
  prefixesSent: string[];
  pwnedChecked: boolean;
}

/**
 * VaultItem[] → DerivedEntry[] (PLAN §5.1). This is the zero-knowledge boundary: the output contains no
 * password, username, URL path, note or name — only the fields of `derivedEntrySchema`.
 * Input items have their `password`/`username` fields cleared as they are processed.
 */
export async function analyze(items: VaultItem[], opts: AnalyzeOptions): Promise<AnalyzeResult> {
  const pwned = opts.fetchRange ? new PwnedChecker(opts.fetchRange) : undefined;
  let pwnedOk = !!pwned;
  const entries: DerivedEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    const domain = it.urls.map(registrableDomain).find((d) => d !== null) ?? null;
    const password = it.password;
    let pwnedCount: number | null = null;
    if (password !== null && pwned && pwnedOk) {
      try {
        pwnedCount = await pwned.count(password);
      } catch {
        // Provider off or unreachable: report "not checked" for the whole import, not a partial picture.
        pwnedOk = false;
      }
    }
    const s =
      password !== null
        ? strength(password, [it.username ?? '', domain?.split('.')[0] ?? ''].filter(Boolean))
        : null;
    entries.push({
      domain,
      usernameBidx: it.username ? await usernameIndex(opts.keys, it.username) : null,
      strength: s?.score ?? null,
      crackBucket: s?.crackBucket ?? null,
      lengthBucket: password !== null ? lengthBucket(password) : null,
      pwnedCount,
      reuseGroup: password !== null ? await passwordReuseTag(opts.keys, password) : null,
      householdReuseTag:
        password !== null && opts.keys.household ? await reuseTag(opts.keys.household, password) : null,
      urlInsecure: it.urls.some((u) => /^http:\/\//i.test(u)),
      hasTotp: it.hasTotp,
      hasPasskey: it.hasPasskey,
      pwModifiedAt: it.modifiedAt,
    });
    // Drop plaintext references as soon as the entry is done (JS strings can't be zeroed).
    it.password = null;
    it.username = null;
    opts.onProgress?.(i + 1, items.length);
  }
  if (!pwnedOk) for (const e of entries) e.pwnedCount = null;
  return { entries, prefixesSent: [...(pwned?.prefixesSent ?? [])], pwnedChecked: pwnedOk };
}
export * from './cswrap.ts';
