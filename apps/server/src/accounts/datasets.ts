import { domainAndParents } from './tiers.ts';

/**
 * Parsers for the 2FA Directory (v4) and Passkeys Directory (v1) datasets (ADR 0013). Pure functions:
 * untrusted JSON in, a bounded map of known fields out. Links survive only as https URLs because
 * the UI renders them as clickable links.
 */

export class DatasetParseError extends Error {}

export const TWOFA_DIRECTORY_METHODS = [
  'sms',
  'call',
  'email',
  'totp',
  'u2f',
  'custom-software',
  'custom-hardware',
] as const;

export interface TwofaSite {
  methods: string[];
  documentation: string | null;
  recovery: string | null;
}
export interface PasskeySite {
  passwordless: boolean;
  mfa: boolean;
  documentation: string | null;
}

const MAX_ENTRIES = 50_000;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

export function safeHttpsUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 500) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function entries(json: unknown): [string, Record<string, unknown>][] {
  if (!isObject(json)) throw new DatasetParseError('not an object');
  const out: [string, Record<string, unknown>][] = [];
  for (const [k, v] of Object.entries(json)) {
    const domain = k.trim().toLowerCase();
    if (!DOMAIN_RE.test(domain) || !isObject(v)) continue;
    out.push([domain, v]);
    if (out.length > MAX_ENTRIES) throw new DatasetParseError('too many entries');
  }
  return out;
}

/** `{ "example.com": { methods: [...], documentation, recovery } }`; `{}` = no 2FA. */
export function parseTwofaV4(json: unknown): Map<string, TwofaSite> {
  const out = new Map<string, TwofaSite>();
  for (const [domain, v] of entries(json)) {
    const methods = Array.isArray(v.methods)
      ? [
          ...new Set(
            v.methods.filter((m): m is string => (TWOFA_DIRECTORY_METHODS as readonly unknown[]).includes(m)),
          ),
        ]
      : [];
    out.set(domain, {
      methods,
      documentation: safeHttpsUrl(v.documentation),
      recovery: safeHttpsUrl(v.recovery),
    });
  }
  return out;
}

/** `{ "example.com": { passwordless: "allowed", mfa: "allowed", documentation } }`. */
export function parsePasskeysV1(json: unknown): Map<string, PasskeySite> {
  const out = new Map<string, PasskeySite>();
  for (const [domain, v] of entries(json)) {
    const passwordless = v.passwordless === 'allowed';
    const mfa = v.mfa === 'allowed';
    // Sites listed without passkey support carry only contact details: nothing to keep.
    if (!passwordless && !mfa) continue;
    out.set(domain, { passwordless, mfa, documentation: safeHttpsUrl(v.documentation) });
  }
  return out;
}

/** How to delete an account (JustDeleteMe `sites.json`, ADR 0028). */
export const DELETION_DIFFICULTIES = ['easy', 'medium', 'hard', 'limited', 'impossible'] as const;
export interface DeletionSite {
  url: string | null;
  difficulty: (typeof DELETION_DIFFICULTIES)[number];
  /** Deletion is done by emailing the service. */
  byEmail: boolean;
}

/** `[{ name, url, difficulty, domains: [...], email? }]`; the first entry naming a domain wins. */
export function parseJdm(json: unknown): Map<string, DeletionSite> {
  if (!Array.isArray(json)) throw new DatasetParseError('not an array');
  if (json.length > MAX_ENTRIES) throw new DatasetParseError('too many entries');
  const out = new Map<string, DeletionSite>();
  for (const v of json) {
    if (!isObject(v) || !Array.isArray(v.domains)) continue;
    const difficulty = DELETION_DIFFICULTIES.find((d) => d === v.difficulty);
    if (!difficulty) continue;
    const site: DeletionSite = {
      url: safeHttpsUrl(v.url),
      difficulty,
      byEmail: typeof v.email === 'string' && v.email.length > 0,
    };
    for (const d of v.domains.slice(0, 50)) {
      if (typeof d !== 'string') continue;
      const domain = d
        .trim()
        .toLowerCase()
        .replace(/^www\./, '');
      if (DOMAIN_RE.test(domain) && !out.has(domain)) out.set(domain, site);
    }
  }
  return out;
}

/** Look up a domain, then its parents (accounts.example.com → example.com). */
export function lookupSite<T>(map: ReadonlyMap<string, T>, domain: string): T | null {
  for (const d of domainAndParents(domain)) {
    const hit = map.get(d);
    if (hit) return hit;
  }
  return null;
}
