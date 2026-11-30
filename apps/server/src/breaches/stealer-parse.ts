import { z } from 'zod';
import { normalizeDomain, ParseError } from './parse.ts';

/**
 * Pure parsers for infostealer and domain-search responses (ADR 0023). Upstream data is untrusted:
 * known fields only, sizes bounded, everything else dropped unread.
 */

export const MAX_SITES = 500;

/** Normalised, deduped, sorted, capped site list. Invalid entries are dropped. */
function sites(list: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const v of list) {
    const d = typeof v === 'string' ? normalizeDomain(v) : null;
    if (d) out.add(d);
    if (out.size >= MAX_SITES) break;
  }
  return [...out].sort();
}

/** HIBP `GET /stealerLogsByEmail/{email}` 200 body: a sorted array of website domains. */
export function parseHibpStealerByEmail(body: unknown): string[] {
  if (!Array.isArray(body) || body.length > 10_000) throw new ParseError('hibp stealer');
  return sites(body);
}

/** HIBP `GET /subscribedDomains`: verified domain names only. */
export function parseSubscribedDomains(body: unknown): string[] {
  const r = z
    .array(z.object({ DomainName: z.string().max(253) }).loose())
    .max(10_000)
    .safeParse(body);
  if (!r.success) throw new ParseError('hibp subscribed domains');
  return [
    ...new Set(r.data.map((d) => normalizeDomain(d.DomainName)).filter((d): d is string => !!d)),
  ].sort();
}

const ALIAS = z.string().min(1).max(64);

/** `{ alias: [names or sites] }` maps from domain search (breachedDomain, stealerLogsByEmailDomain). */
function aliasMap(body: unknown, what: string, value: (v: string[]) => string[]): Record<string, string[]> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ParseError(what);
  const entries = Object.entries(body as Record<string, unknown>);
  if (entries.length > 100_000) throw new ParseError(what);
  const out: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
  for (const [alias, v] of entries) {
    const a = ALIAS.safeParse(alias.trim().toLowerCase());
    if (!a.success || !Array.isArray(v)) continue;
    const vals = value(v.filter((x): x is string => typeof x === 'string').slice(0, 5000));
    if (vals.length) out[a.data] = vals;
  }
  return out;
}

export const parseHibpDomainBreaches = (body: unknown) =>
  aliasMap(body, 'hibp domain', (v) =>
    [...new Set(v.map((n) => n.trim()).filter((n) => n && n.length <= 200))].sort(),
  );

export const parseHibpDomainStealer = (body: unknown) => aliasMap(body, 'hibp domain stealer', sites);

/** What Hirz keeps from one Hudson Rock stealer record. Everything else is dropped unread. */
export interface StealerRecord {
  /** Stable key within the identity: the compromise date, or an index when it is missing. */
  key: string;
  observedAt: number | null;
  os: string | null;
  computerName: string | null;
  services: { corporate: number | null; user: number | null };
}

const short = (v: unknown, max = 120): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e9 ? v : null;

/**
 * Hudson Rock `search-by-email` (format unverified, ADR 0023). A hit is a non-empty `stealers` array;
 * `{ stealers: [] }` is a clean result; any other shape is an error (fail closed).
 */
export function parseHudsonRock(body: unknown): StealerRecord[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ParseError('hudson rock');
  const list = (body as { stealers?: unknown }).stealers;
  if (!Array.isArray(list) || list.length > 1000) throw new ParseError('hudson rock');
  const out = new Map<string, StealerRecord>();
  list.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') return;
    const r = raw as Record<string, unknown>;
    const date = short(r.date_compromised, 40);
    const t = date ? Date.parse(date) : NaN;
    const observedAt = Number.isFinite(t) ? t : null;
    const key = observedAt !== null ? new Date(observedAt).toISOString() : `n${i}`;
    if (out.has(key)) return;
    out.set(key, {
      key,
      observedAt,
      os: short(r.operating_system),
      computerName: short(r.computer_name),
      services: { corporate: count(r.total_corporate_services), user: count(r.total_user_services) },
    });
  });
  return [...out.values()];
}
