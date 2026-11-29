import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';
import { accountDomainSchema, CRITICAL_CATEGORIES, type CriticalCategory, type Tier } from '@hirz/shared';

/** Tier suggestions from `data/critical-domains.yml` (PLAN §2.3, ADR 0013). */

const domainList = z.array(accountDomainSchema);
const fileSchema = z
  .object({
    critical: z
      .object(Object.fromEntries(CRITICAL_CATEGORIES.map((c) => [c, domainList.default([])])))
      .strict(),
    high: domainList.default([]),
  })
  .strict();

export interface TierTable {
  critical: Map<string, CriticalCategory>;
  high: Set<string>;
}

export const DEFAULT_CRITICAL_DOMAINS = fileURLToPath(
  new URL('../../../../data/critical-domains.yml', import.meta.url),
);

export function loadTierTable(path = DEFAULT_CRITICAL_DOMAINS): TierTable {
  const r = fileSchema.safeParse(parse(readFileSync(path, 'utf8')));
  if (!r.success) throw new Error(`invalid critical-domains.yml: ${r.error.issues[0]?.message ?? 'schema'}`);
  const critical = new Map<string, CriticalCategory>();
  for (const c of CRITICAL_CATEGORIES) for (const d of r.data.critical[c] ?? []) critical.set(d, c);
  return { critical, high: new Set(r.data.high) };
}

/** The domain itself, then each parent: a.b.example.com → [a.b.example.com, b.example.com, example.com]. */
export function domainAndParents(domain: string): string[] {
  const parts = domain.toLowerCase().split('.').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) out.push(parts.slice(i).join('.'));
  return out;
}

export function suggestTier(
  table: TierTable,
  domain: string,
): { tier: Tier; category: CriticalCategory | null } {
  for (const d of domainAndParents(domain)) {
    const category = table.critical.get(d);
    if (category) return { tier: 'critical', category };
    if (table.high.has(d)) return { tier: 'high', category: null };
  }
  return { tier: 'normal', category: null };
}
