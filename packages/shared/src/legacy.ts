import { z } from 'zod';
import { localeSchema } from './api.ts';
import { emailSchema } from './breaches.ts';

/** Digital legacy / emergency access (PLAN §2.12, ADR 0039). */
export const LEGACY_WARNING_DAYS = [14, 7, 1] as const;
export const LEGACY_MIN_DAYS = 30;
export const LEGACY_MAX_DAYS = 730;
export const LEGACY_DEFAULT_DAYS = 90;
export const LEGACY_MAX_CONTACTS = 5;
export const LEGACY_NOTE_MAX = 2000;
/** Why legacy can't be turned on (yet). */
export const LEGACY_BLOCKERS = [
  'demo',
  'smtp',
  'email_provider',
  'no_verified_contact',
  'no_channel',
] as const;
export type LegacyBlocker = (typeof LEGACY_BLOCKERS)[number];

export const legacyContactSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  locale: localeSchema,
  verifiedAt: z.number().nullable(),
  /** A code was sent and is still valid (not yet verified). */
  codePending: z.boolean(),
  createdAt: z.number(),
});
export type LegacyContact = z.infer<typeof legacyContactSchema>;

export const legacyStateSchema = z.object({
  enabled: z.boolean(),
  inactivityDays: z.number().int(),
  note: z.string(),
  releasedAt: z.number().nullable(),
  /** Empty when it can be enabled. */
  blockers: z.array(z.enum(LEGACY_BLOCKERS)),
  lastActiveAt: z.number(),
  /** When each warning would go out and when the kit would be released, for the current cycle. */
  warnAt: z.array(z.object({ days: z.number(), at: z.number(), sentAt: z.number().nullable() })),
  releaseAt: z.number(),
  contacts: z.array(legacyContactSchema),
});
export type LegacyState = z.infer<typeof legacyStateSchema>;

export const legacyUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    inactivityDays: z.number().int().min(LEGACY_MIN_DAYS).max(LEGACY_MAX_DAYS).optional(),
    note: z.string().max(LEGACY_NOTE_MAX).optional(),
  })
  .strict();

export const legacyContactCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    email: emailSchema,
    locale: localeSchema,
  })
  .strict();

export const legacyVerifySchema = z.object({ code: z.string().trim().min(4).max(20) }).strict();
