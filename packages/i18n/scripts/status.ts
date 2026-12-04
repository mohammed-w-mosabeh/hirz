/**
 * Translation status (ADR 0045, docs/translating.md).
 *   node packages/i18n/scripts/status.ts              coverage of every locale
 *   node packages/i18n/scripts/status.ts missing fr   untranslated keys of `fr` as JSON (English text)
 * Run from the repository root (`pnpm i18n:status`).
 */
import { LOCALES } from '@hirz/shared';
import { en } from '../src/catalogs.ts';
import { catalogs, coverage, flatten } from '../src/index.ts';

const [cmd, code] = process.argv.slice(2);

function unflatten(pairs: [string, string][]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of pairs) {
    const parts = key.split('.');
    let node = out;
    for (const p of parts.slice(0, -1)) node = (node[p] ??= {}) as Record<string, unknown>;
    node[parts.at(-1)!] = value;
  }
  return out;
}

if (cmd === 'missing') {
  const own = catalogs[code as keyof typeof catalogs];
  if (!own) {
    console.error(`unknown locale "${code}"; add it to LOCALES first`);
    process.exit(2);
  }
  const have = new Map(flatten(own));
  const missing = flatten(en).filter(([k]) => !have.get(k)?.trim());
  process.stdout.write(`${JSON.stringify(unflatten(missing), null, 2)}\n`);
} else {
  const total = flatten(en).length;
  for (const l of LOCALES) {
    const pct = (coverage(l.code) * 100).toFixed(1);
    process.stdout.write(
      `${l.code.padEnd(6)} ${l.tier.padEnd(10)} ${pct.padStart(5)}%  of ${total}  ${l.nativeName}\n`,
    );
  }
}
