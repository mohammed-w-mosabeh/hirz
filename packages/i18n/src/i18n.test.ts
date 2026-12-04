import { describe, expect, it } from 'vitest';
import { ERROR_CODES, FINDING_KINDS, LOCALES, PILLARS, PROVIDER_CATEGORIES, PROVIDERS } from '@hirz/shared';
import {
  catalogs,
  coverage,
  dirFor,
  flatten,
  icuArgs,
  intlLocale,
  resources,
  withFallback,
} from './index.ts';

const en = resources.en.translation as unknown as Record<string, unknown>;
const ar = resources.ar.translation as unknown as Record<string, unknown>;
const enMap = new Map(flatten(en));
const arMap = new Map(flatten(ar));

describe('catalog parity (PLAN §18.7)', () => {
  it('en and ar have exactly the same keys', () => {
    expect([...arMap.keys()].sort()).toEqual([...enMap.keys()].sort());
  });

  it('every message is non-empty and uses the same ICU arguments in both languages', () => {
    for (const [key, msg] of enMap) {
      expect(msg, key).toBeTruthy();
      expect(arMap.get(key), key).toBeTruthy();
      expect(icuArgs(arMap.get(key)!), key).toEqual(icuArgs(msg));
    }
  });

  it('has a translation for every server error code', () => {
    for (const code of Object.keys(ERROR_CODES)) {
      expect(enMap.get(`errors.${code}`), code).toBeTruthy();
    }
  });

  it('discloses every external provider on the Privacy page (PLAN §5.4)', () => {
    for (const p of PROVIDERS) {
      for (const field of ['name', 'purpose', 'sends']) {
        expect(enMap.get(`providers.${p.id}.${field}`), `${p.id}.${field}`).toBeTruthy();
      }
    }
    for (const c of PROVIDER_CATEGORIES) expect(enMap.get(`privacy.category.${c}`), c).toBeTruthy();
  });
});

describe('every locale (ADR 0045)', () => {
  it.each(LOCALES.map((l) => [l.code, l] as const))(
    '%s: only English keys, same ICU arguments',
    (code, l) => {
      const own = flatten(catalogs[code]);
      for (const [key, msg] of own) {
        expect(enMap.has(key), `${code}: unknown key ${key}`).toBe(true);
        expect(typeof msg === 'string' && msg.trim() !== '', `${code}: empty ${key}`).toBe(true);
        expect(icuArgs(msg), `${code}: ${key}`).toEqual(icuArgs(enMap.get(key)!));
      }
      // Core locales are complete; community ones fall back to English per key.
      if (l.tier === 'core') expect(coverage(code)).toBe(1);
      expect(new Map(flatten(resources[code].translation as never)).size).toBe(enMap.size);
    },
  );

  it('fills a partial catalog from English and ignores stale or mistyped keys', () => {
    const base = { a: 'A', g: { b: 'B', c: 'C' } };
    expect(
      withFallback(base, { g: { b: 'b!', x: 'stale' }, a: { nested: 'wrong type' }, y: 'extra' }),
    ).toEqual({
      a: 'A',
      g: { b: 'b!', c: 'C' },
    });
    expect(withFallback(base, { a: '  ', g: 'flat' })).toEqual(base);
    expect(withFallback(base, JSON.parse('{"__proto__":{"a":"x"}}'))).toEqual(base);
  });
});

describe('findings copy (PLAN §12: what happened, why it matters, how to fix)', () => {
  it('has title, why, fix and short text for every finding kind, and a name for every pillar', () => {
    for (const k of FINDING_KINDS)
      for (const field of ['title', 'why', 'fix', 'short'])
        expect(enMap.get(`findings.kind.${k}.${field}`), `${k}.${field}`).toBeTruthy();
    for (const p of PILLARS) expect(enMap.get(`score.pillar.${p}`), p).toBeTruthy();
  });
});

describe('locale helpers', () => {
  it('maps direction and numbering systems', () => {
    expect(dirFor('ar')).toBe('rtl');
    expect(dirFor('en')).toBe('ltr');
    expect(dirFor('xx')).toBe('ltr');
    expect(new Intl.NumberFormat(intlLocale('ar', 'arab')).format(12)).toBe('١٢');
    expect(new Intl.NumberFormat(intlLocale('ar', 'latn')).format(12)).toBe('12');
  });
  it('extracts top-level ICU arguments only', () => {
    expect(icuArgs('Hi {name}, {count, plural, one {# item} other {# items}}')).toEqual(['count', 'name']);
  });
});
