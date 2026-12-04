import type { Locale } from '@hirz/shared';
import ar from './locales/ar.json' with { type: 'json' };
import en from './locales/en.json' with { type: 'json' };

export { en };

/**
 * The catalog of each locale in LOCALES (packages/shared/src/constants.ts). A community catalog may be
 * partial: add its import and entry here (docs/translating.md).
 */
export const catalogs: Record<Locale, Record<string, unknown>> = { en, ar };
