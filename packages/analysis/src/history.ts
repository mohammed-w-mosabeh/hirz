import type { HostVisits } from '@hirz/importers';
import { registrableDomain } from './domain.ts';

/** One site suggested from browser history (ADR 0029). */
export interface HistoryCandidate {
  domain: string;
  visits: number;
  accountVisits: number;
  /** Seen on a sign-in or account page: probably an account, preselected in the UI. */
  likely: boolean;
}

/**
 * Group hostnames by registrable domain, drop the ones already in the inventory, rank likely accounts
 * first, then by visits.
 */
export function historyCandidates(
  hosts: readonly HostVisits[],
  known: ReadonlySet<string>,
): HistoryCandidate[] {
  const by = new Map<string, HistoryCandidate>();
  for (const h of hosts) {
    const domain = registrableDomain(h.host);
    if (!domain || known.has(domain)) continue;
    const c = by.get(domain) ?? { domain, visits: 0, accountVisits: 0, likely: false };
    c.visits += h.visits;
    c.accountVisits += h.accountVisits;
    c.likely = c.accountVisits > 0;
    by.set(domain, c);
  }
  return [...by.values()].sort(
    (a, b) => Number(b.likely) - Number(a.likely) || b.visits - a.visits || a.domain.localeCompare(b.domain),
  );
}
