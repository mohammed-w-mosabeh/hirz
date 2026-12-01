import type { Account, Compartments } from '@hirz/shared';

/**
 * Email compartmentalization (PLAN §2.3, ADR 0028). Pure. A critical account is *isolated* when no
 * normal-tier account signs in with the same email address.
 */

/** Everyday accounts on one address before Hirz suggests aliases. */
export const ALIAS_THRESHOLD = 10;
/** Everyday accounts sharing a critical account's address before it's a finding. */
export const SHARED_THRESHOLD = 3;

export function compartments(
  accounts: readonly Account[],
  emails: readonly { id: string; label: string | null }[],
): Compartments {
  const active = accounts.filter((a) => a.status === 'active');
  const rows = emails.map((e) => {
    const on = active.filter((a) => a.identityId === e.id);
    return {
      identityId: e.id,
      critical: on.filter((a) => a.tier === 'critical').length,
      high: on.filter((a) => a.tier === 'high').length,
      normal: on.filter((a) => a.tier === 'normal').length,
    };
  });
  const byId = new Map(rows.map((r) => [r.identityId, r]));
  const crit = active.filter((a) => a.tier === 'critical' && a.identityId && byId.has(a.identityId));
  const isolated = crit.filter((a) => byId.get(a.identityId!)!.normal === 0).length;
  return {
    score: crit.length ? Math.round((isolated / crit.length) * 100) : null,
    emails: rows.filter((r) => r.critical + r.high + r.normal > 0),
    sharedWithCritical: rows
      .filter((r) => r.critical > 0 && r.normal >= SHARED_THRESHOLD)
      .map((r) => r.identityId),
    aliasCandidates: rows.filter((r) => r.normal >= ALIAS_THRESHOLD).map((r) => r.identityId),
  };
}
