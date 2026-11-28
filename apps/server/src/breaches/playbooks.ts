import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';

/** Breach remediation playbooks from `data/playbooks/*.yaml` (PLAN §2.2, ADR 0011). */

const KEY = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);
const playbookSchema = z
  .object({
    key: KEY,
    priority: z.number().int().min(0).max(1000),
    effortMinutes: z.number().int().min(1).max(600),
    always: z.boolean().default(false),
    dataClasses: z.array(z.string().min(1)).default([]),
    flags: z.array(z.string().min(1)).default([]),
    steps: z.array(KEY).min(1),
  })
  .strict();
export type Playbook = z.infer<typeof playbookSchema>;

export const DEFAULT_PLAYBOOK_DIR = fileURLToPath(new URL('../../../../data/playbooks', import.meta.url));

export function loadPlaybooks(dir = DEFAULT_PLAYBOOK_DIR): Playbook[] {
  const out: Playbook[] = [];
  for (const f of readdirSync(dir)
    .filter((n) => /\.ya?ml$/.test(n))
    .sort()) {
    const r = playbookSchema.safeParse(parse(readFileSync(join(dir, f), 'utf8')));
    if (!r.success) throw new Error(`invalid playbook ${f}: ${r.error.issues[0]?.message ?? 'schema'}`);
    out.push(r.data);
  }
  const keys = new Set(out.map((p) => p.key));
  if (keys.size !== out.length) throw new Error('duplicate playbook key');
  return out.sort((a, b) => b.priority - a.priority);
}

export interface PlanInput {
  dataClasses: string[];
  flags: Record<string, boolean>;
}

/** Playbooks triggered by a breach, highest priority first. */
export function planFor(playbooks: Playbook[], breach: PlanInput): Playbook[] {
  const classes = new Set(breach.dataClasses.map((c) => c.toLowerCase()));
  return playbooks.filter(
    (p) =>
      p.always ||
      p.dataClasses.some((c) => classes.has(c.toLowerCase())) ||
      p.flags.some((f) => breach.flags[f] === true),
  );
}
