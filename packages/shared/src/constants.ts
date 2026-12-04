export const API_PREFIX = '/api/v1';
/**
 * Languages Hirz offers (ADR 0045). `core` locales are complete and kept in parity with English by the
 * test suite; `community` locales may be partial and fall back to English key by key. Adding one: an
 * entry here and its catalog in packages/i18n (see docs/translating.md).
 */
export interface LocaleInfo {
  code: string;
  /** The language's name in itself, shown in pickers. */
  nativeName: string;
  dir: 'ltr' | 'rtl';
  tier: 'core' | 'community';
}
export const LOCALES = [
  { code: 'en', nativeName: 'English', dir: 'ltr', tier: 'core' },
  { code: 'ar', nativeName: 'العربية', dir: 'rtl', tier: 'core' },
] as const satisfies readonly LocaleInfo[];
export type Locale = (typeof LOCALES)[number]['code'];
export const SUPPORTED_LOCALES = LOCALES.map((l) => l.code) as [Locale, ...Locale[]];
export const localeInfo = (code: string): LocaleInfo | undefined => LOCALES.find((l) => l.code === code);
export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
export const NUMERAL_SYSTEMS = ['latn', 'arab'] as const;
export type NumeralSystem = (typeof NUMERAL_SYSTEMS)[number];
export const THREAT_PROFILES = ['everyday', 'elevated', 'high_risk'] as const;
export type ThreatProfile = (typeof THREAT_PROFILES)[number];
export const USER_ROLES = ['admin', 'user'] as const;
export type UserRole = (typeof USER_ROLES)[number];
export const CSRF_HEADER = 'x-csrf-token';
export const SESSION_COOKIE = 'hirz_sid';
export const PRE_CSRF_COOKIE = 'hirz_pcsrf';
/** WebAuthn PRF evaluation input label (ADR 0004). */
export const PRF_LABEL = 'hirz-cs-v1';
