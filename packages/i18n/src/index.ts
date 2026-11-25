import type { Locale, NumeralSystem } from '@hirz/shared';
import ar from './locales/ar.json' with { type: 'json' };
import en from './locales/en.json' with { type: 'json' };

export const resources = { en: { translation: en }, ar: { translation: ar } } as const;
export type Catalog = typeof en;

export const RTL_LOCALES: ReadonlySet<Locale> = new Set(['ar']);
export const dirFor = (locale: Locale): 'rtl' | 'ltr' => (RTL_LOCALES.has(locale) ? 'rtl' : 'ltr');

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
