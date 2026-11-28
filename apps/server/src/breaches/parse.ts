import { z } from 'zod';

/**
 * Pure parsers for breach provider responses (ADR 0011). No I/O here: adapters fetch, these validate.
 * Upstream data is untrusted: every field is checked, unknown fields are dropped, sizes are bounded.
 */

export interface CatalogBreach {
  provider: 'hibp' | 'xposedornot';
  providerKey: string;
  name: string;
  title: string;
  domain: string | null;
  breachDate: string | null;
  addedDate: number | null;
  modifiedDate: number | null;
  pwnCount: number | null;
  dataClasses: string[];
  flags: Record<string, boolean>;
  description: string | null;
}

export class ParseError extends Error {
  constructor(what: string) {
    super(`unexpected ${what} response`);
    this.name = 'ParseError';
  }
}

const NAME = z.string().trim().min(1).max(200);
const FLAG_KEYS = [
  'IsVerified',
  'IsFabricated',
  'IsSensitive',
  'IsRetired',
  'IsSpamList',
  'IsMalware',
  'IsSubscriptionFree',
  'IsStealerLog',
] as const;

const hibpBreach = z.object({
  Name: NAME,
  Title: z.string().max(300).optional(),
  Domain: z.string().max(253).nullish(),
  BreachDate: z.string().max(32).nullish(),
  AddedDate: z.string().max(40).nullish(),
  ModifiedDate: z.string().max(40).nullish(),
  PwnCount: z.number().int().nonnegative().nullish(),
  Description: z.string().max(20_000).nullish(),
  DataClasses: z.array(z.string().max(100)).max(200).nullish(),
  ...Object.fromEntries(FLAG_KEYS.map((k) => [k, z.boolean().nullish()])),
});

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** HTML → plain text: tags dropped, entities decoded, whitespace collapsed. The UI never renders HTML. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const cp = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;

/** Lowercased hostname without a leading "www.", or null if it isn't a plausible domain. */
export function normalizeDomain(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.trim().toLowerCase().replace(/\.$/, '');
  try {
    if (d.includes('/')) d = new URL(d.includes('://') ? d : `https://${d}`).hostname;
  } catch {
    return null;
  }
  d = d.replace(/^www\./, '');
  return DOMAIN_RE.test(d) ? d : null;
}

const toMs = (s: string | null | undefined): number | null => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};
const dateOnly = (s: string | null | undefined): string | null =>
  s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;

function fromHibp(b: z.infer<typeof hibpBreach>): CatalogBreach {
  const flags: Record<string, boolean> = {};
  for (const k of FLAG_KEYS) {
    const v = (b as Record<string, unknown>)[k];
    // "IsVerified" → "verified"
    if (typeof v === 'boolean') flags[k.slice(2, 3).toLowerCase() + k.slice(3)] = v;
  }
  return {
    provider: 'hibp',
    providerKey: b.Name,
    name: b.Name,
    title: b.Title?.trim() || b.Name,
    domain: normalizeDomain(b.Domain),
    breachDate: dateOnly(b.BreachDate),
    addedDate: toMs(b.AddedDate),
    modifiedDate: toMs(b.ModifiedDate),
    pwnCount: b.PwnCount ?? null,
    dataClasses: [...new Set((b.DataClasses ?? []).map((c) => c.trim()).filter(Boolean))],
    flags,
    description: b.Description ? htmlToText(b.Description).slice(0, 5000) : null,
  };
}

/** HIBP `GET /api/v3/breaches`. Invalid entries are skipped; a non-array body is an error. */
export function parseHibpCatalog(body: unknown): { breaches: CatalogBreach[]; skipped: number } {
  if (!Array.isArray(body)) throw new ParseError('hibp catalog');
  const breaches: CatalogBreach[] = [];
  let skipped = 0;
  for (const raw of body) {
    const r = hibpBreach.safeParse(raw);
    if (r.success) breaches.push(fromHibp(r.data));
    else skipped++;
  }
  return { breaches, skipped };
}

/** HIBP `GET /api/v3/breachedaccount/{account}?truncateResponse=true` 200 body → breach names. */
export function parseHibpAccount(body: unknown): string[] {
  const r = z
    .array(z.object({ Name: NAME }))
    .max(5000)
    .safeParse(body);
  if (!r.success) throw new ParseError('hibp account');
  return [...new Set(r.data.map((b) => b.Name))];
}

/**
 * XposedOrNot `GET /v1/check-email/{email}` body → breach names.
 * Found: `{"breaches": [["A", "B"]]}` (nested) — a flat list is accepted too.
 * Not found: `{"Error": "Not found"}` → [].
 */
export function parseXposedOrNot(body: unknown): string[] {
  if (body && typeof body === 'object' && 'Error' in body) {
    const err = (body as { Error: unknown }).Error;
    if (typeof err === 'string' && /not found/i.test(err)) return [];
    throw new ParseError('xposedornot');
  }
  const r = z
    .object({ breaches: z.array(z.union([NAME, z.array(NAME).max(5000)])).max(5000) })
    .safeParse(body);
  if (!r.success) throw new ParseError('xposedornot');
  return [...new Set(r.data.breaches.flat())];
}
