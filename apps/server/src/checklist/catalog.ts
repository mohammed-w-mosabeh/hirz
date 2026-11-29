import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';
import {
  AUTO_CHECKS,
  CHECKLIST_PRIORITIES,
  CHECKLIST_SECTIONS,
  THREAT_PROFILES,
  type AutoCheck,
  type ChecklistSection,
  type ThreatProfile,
} from '@hirz/shared';

/** `data/checklist/checklist.yaml` (ADR 0015), validated at startup. */

const KEY = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);
const fileSchema = z
  .object({
    sections: z.array(z.enum(CHECKLIST_SECTIONS)).min(1),
    items: z
      .array(
        z
          .object({
            key: KEY,
            section: z.enum(CHECKLIST_SECTIONS),
            priority: z.enum(CHECKLIST_PRIORITIES),
            profiles: z.array(z.enum(THREAT_PROFILES)).min(1).optional(),
            weight: z.number().int().min(1).max(3).optional(),
            effortMinutes: z.number().int().min(1).max(600),
            auto: z.enum(AUTO_CHECKS).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export interface CatalogItem {
  key: string;
  section: ChecklistSection;
  priority: (typeof CHECKLIST_PRIORITIES)[number];
  profiles: readonly ThreatProfile[];
  weight: number;
  effortMinutes: number;
  auto: AutoCheck | null;
}

const DEFAULT_PROFILES: Record<CatalogItem['priority'], ThreatProfile[]> = {
  essential: ['everyday', 'elevated', 'high_risk'],
  optional: ['elevated', 'high_risk'],
  advanced: ['high_risk'],
};
const DEFAULT_WEIGHT: Record<CatalogItem['priority'], number> = { essential: 3, optional: 2, advanced: 1 };

export const DEFAULT_CHECKLIST = fileURLToPath(
  new URL('../../../../data/checklist/checklist.yaml', import.meta.url),
);

export function loadChecklist(path = DEFAULT_CHECKLIST): CatalogItem[] {
  const r = fileSchema.safeParse(parse(readFileSync(path, 'utf8')));
  if (!r.success) throw new Error(`invalid checklist.yaml: ${r.error.issues[0]?.message ?? 'schema'}`);
  const keys = new Set(r.data.items.map((i) => i.key));
  if (keys.size !== r.data.items.length) throw new Error('duplicate checklist key');
  const order = new Map(r.data.sections.map((s, i) => [s, i]));
  for (const i of r.data.items)
    if (!order.has(i.section)) throw new Error(`section not listed: ${i.section}`);
  return r.data.items
    .map((i) => ({
      key: i.key,
      section: i.section,
      priority: i.priority,
      profiles: i.profiles ?? DEFAULT_PROFILES[i.priority],
      weight: i.weight ?? DEFAULT_WEIGHT[i.priority],
      effortMinutes: i.effortMinutes,
      auto: i.auto ?? null,
    }))
    .sort((a, b) => order.get(a.section)! - order.get(b.section)!);
}
