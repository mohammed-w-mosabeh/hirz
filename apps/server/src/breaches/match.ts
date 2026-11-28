import { normalizeDomain } from './parse.ts';

/** A breach newly added to the catalog (ADR 0011). */
export interface NewBreach {
  id: string;
  name: string;
  domain: string | null;
  flags: Record<string, boolean>;
}

export interface AccountDomain {
  userId: string;
  accountId: string;
  domain: string;
}

export interface ServiceBreachMatch {
  userId: string;
  accountId: string;
  breachId: string;
}

/** Account domain equals the breach domain or is a subdomain of it (mail.example.com ← example.com). */
export function domainMatches(breachDomain: string, accountDomain: string): boolean {
  const b = normalizeDomain(breachDomain);
  const a = normalizeDomain(accountDomain);
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`);
}

/**
 * "A service you use was breached" (PLAN §2.2): newly added breaches × account domains.
 * Fabricated and spam-list breaches never alert. One match per (account, breach).
 */
export function matchServiceBreaches(added: NewBreach[], accounts: AccountDomain[]): ServiceBreachMatch[] {
  const out = new Map<string, ServiceBreachMatch>();
  for (const b of added) {
    if (!b.domain || b.flags.fabricated || b.flags.spamList) continue;
    for (const a of accounts) {
      if (domainMatches(b.domain, a.domain)) {
        out.set(`${a.accountId}|${b.id}`, { userId: a.userId, accountId: a.accountId, breachId: b.id });
      }
    }
  }
  return [...out.values()];
}
