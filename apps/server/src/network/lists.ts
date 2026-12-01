import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';

/** Hirz's own name lists for router and IoT heuristics (ADR 0024 amendment 2.6c). Names only. */

const fragment = z.string().trim().toLowerCase().min(2).max(60);
const routerFile = z.object({ manufacturers: z.array(fragment).max(500) }).strict();
const iotFile = z.object({ vendors: z.array(fragment).max(500) }).strict();

const dataPath = (name: string) => fileURLToPath(new URL(`../../../../data/${name}`, import.meta.url));

export interface NetLists {
  /** The router's manufacturer is on the shared-default-password list. */
  defaultPasswordRisk(manufacturer: string | undefined): boolean;
  /** The vendor name looks like a smart-home / IoT maker. */
  isIot(vendor: string | null): boolean;
}

function load<T>(schema: z.ZodType<T>, path: string): T {
  const r = schema.safeParse(parse(readFileSync(path, 'utf8')));
  if (!r.success) throw new Error(`invalid ${path}: ${r.error.issues[0]?.message ?? 'schema'}`);
  return r.data;
}

const matcher = (fragments: readonly string[]) => (name: string | null | undefined) => {
  const n = name?.toLowerCase();
  return !!n && fragments.some((f) => n.includes(f));
};

export function loadNetLists(
  routerPath = dataPath('router-default-passwords.yml'),
  iotPath = dataPath('iot-vendors.yml'),
): NetLists {
  return {
    defaultPasswordRisk: matcher(load(routerFile, routerPath).manufacturers),
    isIot: matcher(load(iotFile, iotPath).vendors),
  };
}
