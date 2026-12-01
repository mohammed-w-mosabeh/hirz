import type { Account, BlastEdge, BlastNode, BlastRadius } from '@hirz/shared';

/**
 * Blast-radius graph (PLAN §2.3, ADR 0027): who can take over which account. Pure.
 *
 * Edges point from the controller to what it controls:
 * - identity → account: the account signs in with it (`login`) or recovers through it (`recovery`);
 *   an SMS second factor (`sms_2fa`) is drawn but doesn't count toward reach on its own;
 * - account → email identity: the mail provider's account controls the address (`mailbox`);
 * - account → phone identity: the only carrier account in the inventory (`carrier`, probable);
 * - account → account: the only password manager account controls the accounts in its vault (`vault`).
 */

/** Mail domains → the account domain that controls them (beyond an exact match). */
export const MAIL_PROVIDERS: Readonly<Record<string, string>> = {
  'gmail.com': 'google.com',
  'googlemail.com': 'google.com',
  'outlook.com': 'microsoft.com',
  'hotmail.com': 'microsoft.com',
  'live.com': 'microsoft.com',
  'msn.com': 'microsoft.com',
  'icloud.com': 'apple.com',
  'me.com': 'apple.com',
  'mac.com': 'apple.com',
  'yahoo.com': 'yahoo.com',
  'ymail.com': 'yahoo.com',
  'proton.me': 'proton.me',
  'protonmail.com': 'proton.me',
  'pm.me': 'proton.me',
  'gmx.com': 'gmx.com',
  'gmx.de': 'gmx.net',
  'aol.com': 'aol.com',
  'zoho.com': 'zoho.com',
  'yandex.com': 'yandex.com',
  'yandex.ru': 'yandex.ru',
  'mail.ru': 'mail.ru',
  'fastmail.com': 'fastmail.com',
  'tutanota.com': 'tuta.com',
  'tuta.io': 'tuta.com',
};
/** Account domains that are the same service under another name. */
const SAME_SERVICE: Readonly<Record<string, string>> = {
  'accounts.google.com': 'google.com',
  'live.com': 'microsoft.com',
  'account.microsoft.com': 'microsoft.com',
  'appleid.apple.com': 'apple.com',
  'protonmail.com': 'proton.me',
  'tutanota.com': 'tuta.com',
};
const canon = (d: string) => SAME_SERVICE[d] ?? d;

/** Counted edge kinds: each lets the controller reset or open what it points to. */
const COUNTED = new Set<BlastEdge['kind']>(['login', 'recovery', 'mailbox', 'carrier', 'vault']);

export interface BlastIdentity {
  id: string;
  type: 'email' | 'phone' | 'username';
  value: string;
  label: string | null;
}

export function blastRadius(accounts: readonly Account[], identities: readonly BlastIdentity[]): BlastRadius {
  const active = accounts.filter((a) => a.status === 'active');
  const ids = identities.filter((i) => i.type !== 'username');
  const nodes: BlastNode[] = [
    ...ids.map((i) => ({
      id: `id:${i.id}`,
      kind: i.type as 'email' | 'phone',
      label: i.label ?? i.value,
      tier: null,
      accountId: null,
      reach: 0,
      criticalReach: 0,
    })),
    ...active.map((a) => ({
      id: `acc:${a.id}`,
      kind: 'account' as const,
      label: a.label,
      tier: a.tier,
      accountId: a.id,
      reach: 0,
      criticalReach: 0,
    })),
  ];
  const known = new Set(nodes.map((n) => n.id));
  const edges: BlastEdge[] = [];
  const add = (from: string, to: string, kind: BlastEdge['kind']) => {
    if (
      from !== to &&
      known.has(from) &&
      known.has(to) &&
      !edges.some((e) => e.from === from && e.to === to && e.kind === kind)
    )
      edges.push({ from, to, kind });
  };

  for (const a of active) {
    const to = `acc:${a.id}`;
    if (a.identityId) add(`id:${a.identityId}`, to, 'login');
    if (a.recovery.emailIdentityId) add(`id:${a.recovery.emailIdentityId}`, to, 'recovery');
    if (a.recovery.phoneIdentityId) add(`id:${a.recovery.phoneIdentityId}`, to, 'recovery');
    if (a.twofaPhoneId && a.effectiveMethods.includes('sms')) add(`id:${a.twofaPhoneId}`, to, 'sms_2fa');
  }
  const byDomain = new Map<string, Account[]>();
  for (const a of active) byDomain.set(canon(a.domain), [...(byDomain.get(canon(a.domain)) ?? []), a]);
  for (const i of ids.filter((x) => x.type === 'email')) {
    const domain = i.value.split('@')[1]?.toLowerCase() ?? '';
    for (const a of byDomain.get(canon(MAIL_PROVIDERS[domain] ?? domain)) ?? [])
      add(`acc:${a.id}`, `id:${i.id}`, 'mailbox');
  }
  // Only unambiguous: with two carriers (or two password managers) Hirz can't tell which one.
  const carriers = active.filter((a) => a.category === 'carrier');
  if (carriers.length === 1)
    for (const i of ids.filter((x) => x.type === 'phone'))
      add(`acc:${carriers[0]!.id}`, `id:${i.id}`, 'carrier');
  const managers = active.filter((a) => a.category === 'password_manager');
  if (managers.length === 1)
    for (const a of active.filter((x) => x.inVault)) add(`acc:${managers[0]!.id}`, `acc:${a.id}`, 'vault');

  const out = new Map<string, string[]>();
  for (const e of edges) if (COUNTED.has(e.kind)) out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
  const tierOf = new Map(active.map((a) => [`acc:${a.id}`, a.tier]));
  for (const n of nodes) {
    const seen = new Set<string>([n.id]);
    const queue = [...(out.get(n.id) ?? [])];
    while (queue.length) {
      const x = queue.shift()!;
      if (seen.has(x)) continue;
      seen.add(x);
      queue.push(...(out.get(x) ?? []));
    }
    seen.delete(n.id);
    const accs = [...seen].filter((x) => x.startsWith('acc:'));
    n.reach = accs.length;
    n.criticalReach = accs.filter((x) => tierOf.get(x) === 'critical').length;
  }
  const hubs = nodes
    .filter((n) => n.reach >= 2)
    .sort((a, b) => b.criticalReach - a.criticalReach || b.reach - a.reach || a.label.localeCompare(b.label))
    .map((n) => n.id);
  return { nodes, edges, hubs };
}

/** Accounts that open many others (or a critical one) but aren't marked critical themselves. */
export function unprotectedHubs(b: BlastRadius): BlastNode[] {
  return b.nodes.filter(
    (n) => n.kind === 'account' && n.tier !== 'critical' && (n.reach >= 5 || n.criticalReach >= 1),
  );
}
