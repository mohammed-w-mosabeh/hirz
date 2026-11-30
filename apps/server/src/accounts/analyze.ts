import {
  CHECK_ITEMS,
  TWOFA_METHODS,
  type CheckItem,
  type CheckState,
  type Recovery,
  type SiteSupport,
  type SpofGroup,
  type Tier,
  type TwofaMethod,
} from '@hirz/shared';

/** Pure account analysis: effective 2FA, critical-account checklist, SMS SPOF (ADR 0013). */

export interface VaultFacts {
  hasTotp: boolean;
  hasPasskey: boolean;
}

/** Kinds of the security keys enrolled on an account (ADR 0022). */
export interface KeyFacts {
  hardware: boolean;
  provider: boolean;
}

/** User-declared methods ∪ what the vault shows ∪ enrolled keys. These only ever add. Stable order. */
export function effectiveMethods(
  declared: readonly string[],
  vault: VaultFacts | null,
  keys: KeyFacts | null = null,
): TwofaMethod[] {
  const set = new Set(declared);
  if (vault?.hasTotp) set.add('totp');
  if (vault?.hasPasskey) set.add('passkey');
  if (keys?.hardware) set.add('hardware_key');
  if (keys?.provider) set.add('passkey');
  return TWOFA_METHODS.filter((m) => set.has(m));
}

export interface AnalyzableAccount {
  id: string;
  domain: string;
  label: string;
  tier: Tier;
  status: string;
  methods: readonly TwofaMethod[];
  smsFallback: boolean;
  twofaPhoneId: string | null;
  recovery: Recovery;
}

const usesSms = (a: Pick<AnalyzableAccount, 'methods' | 'smsFallback'>) =>
  a.smsFallback || a.methods.includes('sms');

/** Critical-account hardening checklist (PLAN §2.3). */
export function hardening(
  a: Pick<AnalyzableAccount, 'methods' | 'smsFallback' | 'recovery'>,
  site: SiteSupport,
): { item: CheckItem; state: CheckState }[] {
  const m = new Set(a.methods);
  const siteMethods = site.twofa?.methods;
  const state: Record<CheckItem, CheckState> = {
    phishing_resistant:
      m.has('passkey') || m.has('hardware_key')
        ? 'done'
        : siteMethods && !siteMethods.includes('u2f') && !site.passkeys
          ? 'na'
          : 'todo',
    recovery_codes: a.recovery.codesStored ? 'done' : 'todo',
    recovery_contact:
      (a.recovery.emailIdentityId || a.recovery.phoneIdentityId) && a.recovery.verified ? 'done' : 'todo',
    no_sms: !usesSms(a)
      ? 'done'
      : // SMS is unavoidable when the site offers nothing better.
        siteMethods && siteMethods.every((x) => x === 'sms' || x === 'call') && !site.passkeys
        ? 'na'
        : 'todo',
  };
  return CHECK_ITEMS.map((item) => ({ item, state: state[item] }));
}

const TIER_ORDER: Record<Tier, number> = { critical: 0, high: 1, normal: 2 };

/**
 * SMS / phone single-point-of-failure report (PLAN §2.3): accounts grouped by the phone they rely on
 * for SMS 2FA or recovery. SMS with no phone chosen lands in the `null` group.
 */
export function smsSpof(
  accounts: readonly AnalyzableAccount[],
  carrierLocked: ReadonlySet<string>,
): SpofGroup[] {
  const groups = new Map<string | null, SpofGroup['accounts']>();
  const add = (key: string | null, row: SpofGroup['accounts'][number]) => {
    const list = groups.get(key) ?? groups.set(key, []).get(key)!;
    const cur = list.find((x) => x.id === row.id);
    if (cur) {
      cur.via = [...new Set([...cur.via, ...row.via])].sort() as typeof cur.via;
      cur.soleFactor ||= row.soleFactor;
    } else list.push(row);
  };
  for (const a of accounts) {
    if (a.status !== 'active') continue;
    const base = { id: a.id, domain: a.domain, label: a.label, tier: a.tier };
    if (usesSms(a)) {
      add(a.twofaPhoneId, {
        ...base,
        via: ['twofa'],
        soleFactor: a.methods.every((m) => m === 'sms'),
      });
    }
    const rp = a.recovery.phoneIdentityId;
    if (rp) {
      add(rp, {
        ...base,
        via: ['recovery'],
        soleFactor: !a.recovery.emailIdentityId && !a.recovery.codesStored,
      });
    }
  }
  return [...groups]
    .map(([phoneIdentityId, list]) => ({
      phoneIdentityId,
      carrierLocked: phoneIdentityId !== null && carrierLocked.has(phoneIdentityId),
      accounts: list.sort(
        (x, y) => TIER_ORDER[x.tier] - TIER_ORDER[y.tier] || x.domain.localeCompare(y.domain),
      ),
    }))
    .sort(
      (x, y) =>
        Number(x.phoneIdentityId === null) - Number(y.phoneIdentityId === null) ||
        y.accounts.length - x.accounts.length,
    );
}
