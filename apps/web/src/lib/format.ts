import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { intlLocale } from '@hirz/i18n';
import type { Locale, NumeralSystem } from '@hirz/shared';
import { useMe } from './queries.ts';

/** Locale-aware formatters honoring the user's numeral preference. */
export function useFormat() {
  const { i18n } = useTranslation();
  const me = useMe();
  const numerals: NumeralSystem = me.data?.user.numerals ?? 'latn';
  const tag = intlLocale(i18n.language as Locale, numerals);
  return useMemo(
    () => ({
      tag,
      dateTime: (ms: number) =>
        new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' }).format(ms),
      date: (ms: number) => new Intl.DateTimeFormat(tag, { dateStyle: 'medium' }).format(ms),
      number: (n: number) => new Intl.NumberFormat(tag).format(n),
    }),
    [tag],
  );
}
