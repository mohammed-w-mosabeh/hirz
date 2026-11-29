import type { AutoCheck } from '@hirz/shared';

/** Facts behind the automatic checklist checks (ADR 0015). Pure. */
export interface AutoFacts {
  imports: number;
  /** Merged entries' reuse groups (null = no tag). */
  reuseGroups: readonly (string | null)[];
  criticalAccounts: readonly { methods: readonly string[]; codesStored: boolean }[];
  monitoredEmails: number;
  phoneIds: readonly string[];
  carrierLocked: ReadonlySet<string>;
}

export function autoChecks(f: AutoFacts): Record<AutoCheck, boolean> {
  const counts = new Map<string, number>();
  for (const g of f.reuseGroups) if (g) counts.set(g, (counts.get(g) ?? 0) + 1);
  const crit = f.criticalAccounts;
  const all = <T>(xs: readonly T[], p: (x: T) => boolean) => xs.length > 0 && xs.every(p);
  return {
    vault_imported: f.imports > 0,
    unique_passwords: f.imports > 0 && [...counts.values()].every((n) => n <= 1),
    twofa_critical: all(crit, (a) => a.methods.length > 0),
    phishing_resistant_critical: all(
      crit,
      (a) => a.methods.includes('passkey') || a.methods.includes('hardware_key'),
    ),
    recovery_codes_critical: all(crit, (a) => a.codesStored),
    breach_monitoring: f.monitoredEmails > 0,
    carrier_lock: all(f.phoneIds, (id) => f.carrierLocked.has(id)),
  };
}
