import { localeInfo, LOCALES, type Locale, type NumeralSystem } from '@hirz/shared';
import { catalogs, en } from './catalogs.ts';

export type Catalog = typeof en;
export { catalogs };

type Tree = Record<string, unknown>;
const isTree = (v: unknown): v is Tree => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * `base` with every string `over` translates replaced (ADR 0045). Only keys English has are taken, and
 * only when the types match, so a partial or stale community catalog can't drop or break a message.
 */
export function withFallback(base: Tree, over: unknown): Tree {
  if (!isTree(over)) return base;
  const out: Tree = {};
  for (const [k, v] of Object.entries(base)) {
    const o = Object.hasOwn(over, k) ? over[k] : undefined;
    if (isTree(v)) out[k] = withFallback(v, o);
    else out[k] = typeof o === 'string' && o.trim() !== '' ? o : v;
  }
  return out;
}

/** Every locale's catalog, complete: missing community strings are the English ones. */
export const resources = Object.fromEntries(
  LOCALES.map((l) => [
    l.code,
    { translation: (l.code === 'en' ? en : withFallback(en, catalogs[l.code])) as Catalog },
  ]),
) as Record<Locale, { translation: Catalog }>;

export const dirFor = (locale: string): 'rtl' | 'ltr' => localeInfo(locale)?.dir ?? 'ltr';
export const RTL_LOCALES: ReadonlySet<string> = new Set(
  LOCALES.filter((l) => l.dir === 'rtl').map((l) => l.code),
);

/** Share of English messages a locale translates, 0–1 (shown next to community languages). */
export function coverage(locale: string): number {
  const own = new Map(flatten(catalogs[locale as Locale] ?? {}));
  const all = flatten(en);
  return all.filter(([k]) => own.get(k)?.trim()).length / all.length;
}

/** BCP 47 tag with the user's numbering-system preference (e.g. `ar-u-nu-latn`). */
export function intlLocale(locale: Locale, numerals: NumeralSystem): string {
  return `${locale}-u-nu-${numerals}`;
}

/** Flatten a nested catalog to [dotted key, message] pairs (used by the parity test and tooling). */
export function flatten(obj: Record<string, unknown>, prefix = ''): [string, string][] {
  return Object.entries(obj).flatMap(([k, v]): [string, string][] =>
    v && typeof v === 'object'
      ? flatten(v as Record<string, unknown>, `${prefix}${k}.`)
      : [[`${prefix}${k}`, String(v)]],
  );
}

/** Extract top-level ICU argument names ({name}, {count, plural, ...}) from a message. */
export function icuArgs(message: string): string[] {
  const out = new Set<string>();
  let depth = 0;
  for (let i = 0; i < message.length; i++) {
    if (message[i] === '{') {
      if (depth === 0) {
        const m = /^\{\s*([A-Za-z_]\w*)\s*[,}]/.exec(message.slice(i));
        if (m) out.add(m[1]!);
      }
      depth++;
    } else if (message[i] === '}') depth--;
  }
  return [...out].sort();
}
