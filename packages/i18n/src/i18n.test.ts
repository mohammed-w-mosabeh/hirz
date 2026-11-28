import { describe, expect, it } from 'vitest';
import { ERROR_CODES, PROVIDER_CATEGORIES, PROVIDERS } from '@hirz/shared';
import { dirFor, flatten, icuArgs, intlLocale, resources } from './index.ts';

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

describe('locale helpers', () => {
  it('maps direction and numbering systems', () => {
    expect(dirFor('ar')).toBe('rtl');
    expect(dirFor('en')).toBe('ltr');
    expect(new Intl.NumberFormat(intlLocale('ar', 'arab')).format(12)).toBe('١٢');
    expect(new Intl.NumberFormat(intlLocale('ar', 'latn')).format(12)).toBe('12');
  });
  it('extracts top-level ICU arguments only', () => {
    expect(icuArgs('Hi {name}, {count, plural, one {# item} other {# items}}')).toEqual(['count', 'name']);
  });
});
