export const API_PREFIX = '/api/v1';
export const SUPPORTED_LOCALES = ['en', 'ar'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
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
