import i18next from 'i18next';
import ICU from 'i18next-icu';
import { initReactI18next } from 'react-i18next';
import { dirFor, resources } from '@hirz/i18n';
import { SUPPORTED_LOCALES, type Locale } from '@hirz/shared';

const STORAGE_KEY = 'hirz.locale';

export function initialLocale(): Locale {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved && (SUPPORTED_LOCALES as readonly string[]).includes(saved)) return saved as Locale;
  // The first browser language Hirz has, by primary subtag ("ar-EG" → "ar").
  for (const tag of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    const primary = tag.toLowerCase().split('-')[0];
    const hit = SUPPORTED_LOCALES.find((l) => l === primary);
    if (hit) return hit;
  }
  return 'en';
}

export async function initI18n(): Promise<typeof i18next> {
  const lng = initialLocale();
  await i18next
    .use(ICU)
    .use(initReactI18next)
    .init({ resources, lng, fallbackLng: 'en', interpolation: { escapeValue: false }, returnNull: false });
  applyDocumentLocale(lng);
  return i18next;
}

export function applyDocumentLocale(locale: Locale): void {
  document.documentElement.lang = locale;
  document.documentElement.dir = dirFor(locale);
}

export async function changeLocale(locale: Locale): Promise<void> {
  localStorage.setItem(STORAGE_KEY, locale);
  await i18next.changeLanguage(locale);
  applyDocumentLocale(locale);
}
