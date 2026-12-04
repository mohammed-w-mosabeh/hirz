import type { ExtensionDigest } from '@hirz/shared';

/** `www.accounts.google.com` → itself and its parents, longest first (`google.com` last). */
export function domainAndParents(host: string): string[] {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) out.push(parts.slice(i).join('.'));
  return out;
}

/** The hostname of an http(s) page, or null for anything else (browser pages, files, IP addresses). */
export function pageHost(url: string | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const h = u.hostname.toLowerCase();
  if (/^[\d.]+$/.test(h) || h.includes(':') || !h.includes('.')) return null;
  return h;
}

function lookup<T>(map: Record<string, T>, host: string): T | undefined {
  for (const d of domainAndParents(host)) if (Object.hasOwn(map, d)) return map[d];
  return undefined;
}

export type Advice =
  /** You have an account here without any second factor, and the site offers one. */
  | 'add_2fa'
  /** You have an account here without 2FA and the site doesn't list any: a unique password matters most. */
  | 'no_2fa_known'
  /** The site supports passkeys and your account doesn't use one yet. */
  | 'add_passkey'
  /** Your account here has 2FA; nothing to do. */
  | 'ok'
  /** Not in your inventory: general information only. */
  | 'not_tracked';

export interface Verdict {
  host: string;
  advice: Advice;
  /** 2FA methods the site offers (2FA Directory), or null when not listed. */
  siteMethods: string[] | null;
  passkeys: 'passwordless' | 'mfa' | null;
  account: ExtensionDigest['accounts'][number] | null;
}

const SECOND_FACTORS = new Set(['sms', 'email', 'totp', 'push', 'hardware_key', 'passkey']);

/** Judge one page against the digest. Pure, local: nothing leaves the browser (ADR 0047). */
export function judge(digest: ExtensionDigest, host: string): Verdict {
  const siteMethods = lookup(digest.twofa, host) ?? null;
  const passkeys = lookup(digest.passkeys, host) ?? null;
  const parents = new Set(domainAndParents(host));
  // The most specific account domain that covers this host, e.g. mail.example.com before example.com.
  const account =
    digest.accounts
      .filter((a) => parents.has(a.domain.toLowerCase()))
      .sort((a, b) => b.domain.length - a.domain.length)[0] ?? null;
  let advice: Advice = 'not_tracked';
  if (account) {
    const has2fa = account.methods.some((m) => SECOND_FACTORS.has(m));
    if (!has2fa) advice = siteMethods?.length || passkeys ? 'add_2fa' : 'no_2fa_known';
    else if (passkeys && !account.methods.includes('passkey')) advice = 'add_passkey';
    else advice = 'ok';
  }
  return { host, advice, siteMethods, passkeys, account };
}

/** Toolbar badge for a verdict: only for accounts you track, so it stays quiet elsewhere. */
export function badgeFor(v: Verdict | null): { text: string; color: string } | null {
  if (!v) return null;
  switch (v.advice) {
    case 'add_2fa':
      return { text: '2FA', color: v.account?.tier === 'normal' ? '#b45309' : '#b91c1c' };
    case 'no_2fa_known':
      return { text: '!', color: '#b45309' };
    case 'add_passkey':
      return { text: 'PK', color: '#1d4ed8' };
    default:
      return null;
  }
}
