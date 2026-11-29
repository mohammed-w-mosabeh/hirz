import { z } from 'zod';
import { NUMERAL_SYSTEMS, SUPPORTED_LOCALES, THEMES, THREAT_PROFILES, USER_ROLES } from './constants.ts';

export const localeSchema = z.enum(SUPPORTED_LOCALES);
export const displayNameSchema = z.string().trim().min(1).max(80);
/** Password for the fallback login method. Length-based policy (NIST SP 800-63B). */
export const passwordSchema = z.string().min(12).max(256);
export const totpCodeSchema = z.string().regex(/^\d{6}$/);

export const setupStatusSchema = z.object({
  setupComplete: z.boolean(),
  /** True once an admin exists but has not yet confirmed backing up the master key. */
  masterKeyBackupPending: z.boolean(),
  masterKeyBackupConfirmed: z.boolean(),
  masterKeyGenerated: z.boolean(),
  publicUrl: z.string(),
  secureContext: z.boolean(),
  demoMode: z.boolean(),
});
export type SetupStatus = z.infer<typeof setupStatusSchema>;

export const handleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,31}$/, { error: 'handle_format' });

export const setupRequestSchema = z.object({
  setupCode: z.string().trim().min(1).max(128),
  displayName: displayNameSchema,
  handle: handleSchema,
  locale: localeSchema,
  timezone: z.string().min(1).max(64).optional(),
});

export const userSchema = z.object({
  id: z.string(),
  handle: z.string(),
  displayName: z.string(),
  role: z.enum(USER_ROLES),
  locale: localeSchema,
  timezone: z.string(),
  theme: z.enum(THEMES),
  numerals: z.enum(NUMERAL_SYSTEMS),
  threatProfile: z.enum(THREAT_PROFILES),
  csMode: z.enum(['prf', 'passphrase', 'none']),
  createdAt: z.number(),
});
export type User = z.infer<typeof userSchema>;

export const meResponseSchema = z.object({
  user: userSchema,
  csrfToken: z.string(),
  security: z.object({
    passkeys: z.array(
      z.object({
        id: z.string(),
        /** WebAuthn credential ID (base64url, public). Used for local PRF unlock (ADR 0012). */
        credentialId: z.string(),
        name: z.string(),
        prfSupported: z.boolean(),
        createdAt: z.number(),
      }),
    ),
    passwordEnabled: z.boolean(),
    totpEnabled: z.boolean(),
  }),
  reauthValidUntil: z.number().nullable(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export const patchMeSchema = z
  .object({
    displayName: displayNameSchema,
    locale: localeSchema,
    timezone: z.string().min(1).max(64),
    theme: z.enum(THEMES),
    numerals: z.enum(NUMERAL_SYSTEMS),
    threatProfile: z.enum(THREAT_PROFILES),
  })
  .partial()
  .strict();

export const passwordLoginSchema = z.object({
  handle: z.string().trim().toLowerCase().min(1).max(32),
  password: z.string().min(1).max(256),
  totp: totpCodeSchema.optional(),
});

export const setPasswordSchema = z.object({ password: passwordSchema });

export const totpEnrollResponseSchema = z.object({ secret: z.string(), otpauthUrl: z.string() });
export const totpVerifySchema = z.object({ code: totpCodeSchema });

export const reauthPasswordSchema = z.object({
  password: z.string().min(1).max(256),
  totp: totpCodeSchema.optional(),
});

/** `lastSix` is required when Hirz generated the key; operator-provided keys only need the acknowledgement. */
export const confirmKeyBackupSchema = z.object({
  acknowledged: z.literal(true),
  lastSix: z.string().length(6).optional(),
});

export const auditEntrySchema = z.object({
  id: z.number(),
  at: z.number(),
  actor: z.string().nullable(),
  action: z.string(),
  target: z.string().nullable(),
  meta: z.record(z.string(), z.unknown()).nullable(),
  hash: z.string(),
});
export const auditListSchema = z.object({
  entries: z.array(auditEntrySchema),
  chain: z.object({ valid: z.boolean(), checked: z.number(), brokenAt: z.number().nullable() }),
});
export type AuditList = z.infer<typeof auditListSchema>;

/** Self-audit ("Hirz health", ADR 0017). */
export const SELF_AUDIT_STATUSES = ['ok', 'warn', 'fail', 'info'] as const;
export const selfAuditSchema = z.object({
  checks: z.array(
    z.object({
      key: z.string(),
      status: z.enum(SELF_AUDIT_STATUSES),
      /** Interpolation values for the check's text (no secrets). */
      values: z.record(z.string(), z.union([z.string(), z.number()])),
    }),
  ),
  version: z.string(),
});
export type SelfAudit = z.infer<typeof selfAuditSchema>;

export const backupSchema = z.object({
  id: z.string(),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  target: z.string(),
  size: z.number().nullable(),
  status: z.enum(['running', 'ok', 'failed']),
  error: z.string().nullable(),
  restoreTestedAt: z.number().nullable(),
  restoreResult: z.string().nullable(),
});
export const backupListSchema = z.object({
  configured: z.boolean(),
  canTest: z.boolean(),
  dialect: z.enum(['sqlite', 'pg']),
  backups: z.array(backupSchema),
});
export type BackupList = z.infer<typeof backupListSchema>;

/** Typed confirmation for destructive actions: the user's handle. */
export const deleteConfirmSchema = z.object({ confirm: z.string().min(1).max(64) }).strict();
