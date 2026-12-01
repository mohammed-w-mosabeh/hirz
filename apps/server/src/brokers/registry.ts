import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import { parseCsv } from '@hirz/importers';
import type { Broker } from '@hirz/shared';

/** California data broker registry CSV → broker rows (ADR 0033). Pure. */

export class RegistryParseError extends Error {}

export interface RegistryRow {
  key: string;
  name: string;
  dba: string | null;
  website: string | null;
  email: string | null;
  rightsUrl: string | null;
  country: string | null;
}

const MAX_ROWS = 5000;
const EMAIL_RE = /^[^\s@<>"']{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/;

/** "www.x.com" → "https://www.x.com"; anything that isn't a plain http(s) URL → null. */
export function cleanUrl(v: string): string | null {
  const s = v.trim();
  if (!s || s.length > 500 || /\s/.test(s)) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (
      (u.protocol !== 'https:' && u.protocol !== 'http:') ||
      u.username ||
      u.password ||
      !u.hostname.includes('.')
    )
      return null;
    return u.toString();
  } catch {
    return null;
  }
}

const text = (v: string | undefined, max: number) => {
  // Control characters become spaces (registry text is shown in the page and written into letters).
  const s = [...(v ?? '')]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch))
    .join('')
    .trim();
  return s ? s.slice(0, max) : null;
};

export function parseCaRegistry(csv: string): RegistryRow[] {
  const rows = parseCsv(csv);
  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const col = (prefix: string) => header.findIndex((h) => h.startsWith(prefix));
  const c = {
    id: col('broker id'),
    name: col('data broker name'),
    dba: col('doing business as'),
    website: col('data broker primary website'),
    email: col('data broker primary contact email'),
    country: col('data broker country'),
    rights: col("data broker's primary website that contains details on how consumers can exercise"),
  };
  if (c.id < 0 || c.name < 0 || c.website < 0) throw new RegistryParseError('unexpected header');
  if (rows.length - 1 > MAX_ROWS) throw new RegistryParseError('too many rows');
  const out: RegistryRow[] = [];
  const seen = new Set<string>();
  for (const r of rows.slice(1)) {
    const id = (r[c.id] ?? '').trim();
    const name = text(r[c.name], 200);
    if (!/^\d{1,10}$/.test(id) || !name || seen.has(id)) continue;
    seen.add(id);
    const email = (c.email >= 0 ? r[c.email] : '')?.trim() ?? '';
    out.push({
      key: `ca:${id}`,
      name,
      dba: c.dba >= 0 ? text(r[c.dba], 200) : null,
      website: cleanUrl(r[c.website] ?? ''),
      email: EMAIL_RE.test(email) ? email.toLowerCase() : null,
      rightsUrl: c.rights >= 0 ? cleanUrl(r[c.rights] ?? '') : null,
      country: c.country >= 0 ? text(r[c.country], 60) : null,
    });
  }
  if (!out.length) throw new RegistryParseError('no rows');
  return out;
}

const curatedSchema = z.object({
  brokers: z
    .array(
      z.object({
        slug: z.string().regex(/^[a-z0-9-]{2,60}$/),
        name: z.string().min(1).max(200),
        website: z.url({ protocol: /^https$/ }),
        region: z.enum(['uk', 'eu']),
        country: z.string().regex(/^[A-Z]{2}$/),
      }),
    )
    .refine((b) => new Set(b.map((x) => x.slug)).size === b.length, 'duplicate slug'),
});

/** `data/brokers/curated.yaml`, validated at startup. */
export function loadCurated(
  path: URL | string = new URL('../../../../data/brokers/curated.yaml', import.meta.url),
): Broker[] {
  const r = curatedSchema.safeParse(parse(readFileSync(path, 'utf8')));
  if (!r.success) throw new Error(`invalid curated.yaml: ${r.error.issues[0]?.message ?? 'schema'}`);
  return r.data.brokers.map((b) => ({
    key: `cur:${b.slug}`,
    source: 'curated' as const,
    region: b.region,
    name: b.name,
    dba: null,
    website: b.website,
    email: null,
    rightsUrl: null,
    country: b.country,
  }));
}
