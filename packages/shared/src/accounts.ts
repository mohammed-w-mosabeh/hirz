import { z } from 'zod';

/** Account inventory API (PLAN §2.3, ADR 0013). */

export const TWOFA_METHODS = ['sms', 'email', 'totp', 'push', 'hardware_key', 'passkey'] as const;
export type TwofaMethod = (typeof TWOFA_METHODS)[number];
export const TIERS = ['critical', 'high', 'normal'] as const;
export type Tier = (typeof TIERS)[number];
export const ACCOUNT_STATUSES = ['active', 'dormant', 'deleted'] as const;
export const CRITICAL_CATEGORIES = [
  'email',
  'password_manager',
  'banking',
  'cloud_storage',
  'registrar',
  'carrier',
  'platform_id',
] as const;
export type CriticalCategory = (typeof CRITICAL_CATEGORIES)[number];

/** Hostname-ish: lowercase labels, at least one dot. Bounded so free text can't slip in. */
export const accountDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/, 'invalid domain');

const idRef = z.string().min(1).max(64).nullable();

export const recoverySchema = z
  .object({
    emailIdentityId: idRef.default(null),
    phoneIdentityId: idRef.default(null),
    codesStored: z.boolean().default(false),
    /** The user confirmed the recovery email/phone is current and theirs. */
    verified: z.boolean().default(false),
  })
  .strict();
export type Recovery = z.infer<typeof recoverySchema>;

const methodsSchema = z
  .array(z.enum(TWOFA_METHODS))
  .max(TWOFA_METHODS.length)
  .transform((m) => [...new Set(m)]);

export const accountCreateSchema = z
  .object({
    domain: accountDomainSchema,
    label: z.string().trim().min(1).max(80).optional(),
    identityId: idRef.optional(),
    tier: z.enum(TIERS).optional(),
    twofaMethods: methodsSchema.default([]),
    smsFallback: z.boolean().default(false),
    twofaPhoneId: idRef.optional(),
    recovery: recoverySchema.optional(),
    notes: z.string().max(2000).optional(),
    codesLocation: z.string().max(120).optional(),
  })
  .strict();
export type AccountCreate = z.infer<typeof accountCreateSchema>;

export const accountUpdateSchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional(),
    identityId: idRef.optional(),
    /** null = back to the suggested tier. */
    tier: z.enum(TIERS).nullable().optional(),
    twofaMethods: methodsSchema.optional(),
    smsFallback: z.boolean().optional(),
    twofaPhoneId: idRef.optional(),
    recovery: recoverySchema.optional(),
    status: z.enum(ACCOUNT_STATUSES).optional(),
    notes: z.string().max(2000).optional(),
    codesLocation: z.string().max(120).optional(),
    /** Stamp "last reviewed" now. */
    reviewed: z.literal(true).optional(),
    /** Share with (or stop sharing with) your household (ADR 0019). */
    shared: z.boolean().optional(),
  })
  .strict();
export type AccountUpdate = z.infer<typeof accountUpdateSchema>;

export const CHECK_ITEMS = ['phishing_resistant', 'recovery_codes', 'recovery_contact', 'no_sms'] as const;
export type CheckItem = (typeof CHECK_ITEMS)[number];
export const checkStateSchema = z.enum(['done', 'todo', 'na']);
export type CheckState = z.infer<typeof checkStateSchema>;

export const siteSupportSchema = z.object({
  /** 2FA Directory entry; null = site not listed (or dataset not synced). */
  twofa: z
    .object({
      methods: z.array(z.string()),
      documentation: z.string().nullable(),
      recovery: z.string().nullable(),
    })
    .nullable(),
  passkeys: z
    .object({
      passwordless: z.boolean(),
      mfa: z.boolean(),
      documentation: z.string().nullable(),
    })
    .nullable(),
  /** JustDeleteMe entry (ADR 0028); absent when the dataset is off. */
  deletion: z
    .object({
      url: z.string().nullable(),
      difficulty: z.enum(['easy', 'medium', 'hard', 'limited', 'impossible']),
      byEmail: z.boolean(),
    })
    .nullable()
    .optional(),
});
export type SiteSupport = z.infer<typeof siteSupportSchema>;

export const accountSchema = z.object({
  id: z.string(),
  /** Shared with the household (ADR 0019); visible read-only to other members. */
  shared: z.boolean(),
  domain: z.string(),
  label: z.string(),
  identityId: z.string().nullable(),
  tier: z.enum(TIERS),
  tierSource: z.enum(['auto', 'user']),
  suggestedTier: z.enum(TIERS),
  category: z.enum(CRITICAL_CATEGORIES).nullable(),
  twofaMethods: z.array(z.enum(TWOFA_METHODS)),
  /** User-declared ∪ what the vault shows (TOTP secret, passkey) ∪ enrolled keys (ADR 0022). */
  effectiveMethods: z.array(z.enum(TWOFA_METHODS)),
  /** Security keys / passkey providers enrolled on this account (ADR 0022). */
  keyIds: z.array(z.string()),
  smsFallback: z.boolean(),
  twofaPhoneId: z.string().nullable(),
  recovery: recoverySchema,
  notes: z.string(),
  codesLocation: z.string(),
  status: z.enum(ACCOUNT_STATUSES),
  source: z.enum(['import', 'manual']),
  inVault: z.boolean(),
  lastReviewedAt: z.number().nullable(),
  site: siteSupportSchema,
  knownBreaches: z.array(
    z.object({ name: z.string(), title: z.string(), breachDate: z.string().nullable() }),
  ),
  /** Critical accounts only. */
  hardening: z.array(z.object({ item: z.enum(CHECK_ITEMS), state: checkStateSchema })).nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Account = z.infer<typeof accountSchema>;

export const accountListSchema = z.object({
  accounts: z.array(accountSchema),
  datasets: z.object({ twofaSyncedAt: z.number().nullable(), passkeysSyncedAt: z.number().nullable() }),
});
export type AccountList = z.infer<typeof accountListSchema>;

export const spofGroupSchema = z.object({
  /** null = SMS is used but no phone was chosen. */
  phoneIdentityId: z.string().nullable(),
  carrierLocked: z.boolean(),
  accounts: z.array(
    z.object({
      id: z.string(),
      domain: z.string(),
      label: z.string(),
      tier: z.enum(TIERS),
      via: z.array(z.enum(['twofa', 'recovery'])),
      soleFactor: z.boolean(),
    }),
  ),
});
export const spofReportSchema = z.object({ groups: z.array(spofGroupSchema) });
export type SpofReport = z.infer<typeof spofReportSchema>;
export type SpofGroup = z.infer<typeof spofGroupSchema>;

export const carrierLockSchema = z
  .object({ phoneIdentityId: z.string().min(1).max(64), locked: z.boolean() })
  .strict();

/** Blast-radius graph (ADR 0027): who can take over which account. */
export const blastNodeSchema = z.object({
  /** `id:<identityId>` or `acc:<accountId>`. */
  id: z.string(),
  kind: z.enum(['email', 'phone', 'account']),
  label: z.string(),
  tier: z.enum(TIERS).nullable(),
  accountId: z.string().nullable(),
  /** Accounts this node can take over, directly or through others. */
  reach: z.number(),
  criticalReach: z.number(),
});
export type BlastNode = z.infer<typeof blastNodeSchema>;
export const blastEdgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  kind: z.enum(['login', 'recovery', 'sms_2fa', 'mailbox', 'carrier', 'vault']),
});
export type BlastEdge = z.infer<typeof blastEdgeSchema>;
export const blastRadiusSchema = z.object({
  nodes: z.array(blastNodeSchema),
  edges: z.array(blastEdgeSchema),
  /** Node ids that reach ≥ 2 accounts, biggest critical reach first. */
  hubs: z.array(z.string()),
});
export type BlastRadius = z.infer<typeof blastRadiusSchema>;

/** Email compartmentalization (ADR 0028). */
export const compartmentsSchema = z.object({
  /** % of critical accounts whose sign-in email no everyday account uses; null = no data. */
  score: z.number().nullable(),
  emails: z.array(
    z.object({ identityId: z.string(), critical: z.number(), high: z.number(), normal: z.number() }),
  ),
  /** Addresses shared by a critical account and several everyday ones. */
  sharedWithCritical: z.array(z.string()),
  /** Addresses with many everyday accounts: use aliases. */
  aliasCandidates: z.array(z.string()),
});
export type Compartments = z.infer<typeof compartmentsSchema>;

/** Add many sites at once, picked from a browser-history import (ADR 0029). Domains only. */
export const MAX_BULK_ACCOUNTS = 500;
export const accountBulkCreateSchema = z
  .object({
    domains: z.array(accountDomainSchema).min(1).max(MAX_BULK_ACCOUNTS),
    identityId: idRef.optional(),
  })
  .strict();
export type AccountBulkCreate = z.infer<typeof accountBulkCreateSchema>;
export const accountBulkResultSchema = z.object({ added: z.number(), skipped: z.number() });
export type AccountBulkResult = z.infer<typeof accountBulkResultSchema>;
