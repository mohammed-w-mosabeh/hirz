import { z } from 'zod';

/**
 * Zero-knowledge import payload (PLAN §5.1, ADR 0012). Only derived facts; every string field has a
 * tight format so free text (a password, a username) can't be smuggled through.
 */

export const IMPORT_SOURCES = [
  'bitwarden',
  '1password',
  'chromium',
  'firefox',
  'keepassxc',
  'apple',
  'protonpass',
  'lastpass',
  'dashlane',
  'keepass2',
  'enpass',
  'nordpass',
  'generic',
] as const;
export const LENGTH_BUCKETS = ['lt8', '8to11', '12to15', '16to19', '20plus'] as const;
export const CRACK_BUCKETS = ['instant', 'minutes', 'hours', 'days', 'months', 'years', 'centuries'] as const;

/** base64url of 12 bytes (96-bit HMAC). */
const tag96 = z.string().regex(/^[A-Za-z0-9_-]{16}$/);
/** Registrable domain (eTLD+1), punycode, lowercase. */
const domain = z
  .string()
  .max(253)
  .regex(/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/);

export const derivedEntrySchema = z
  .object({
    domain: domain.nullable(),
    usernameBidx: tag96.nullable(),
    strength: z.number().int().min(0).max(4).nullable(),
    crackBucket: z.enum(CRACK_BUCKETS).nullable(),
    lengthBucket: z.enum(LENGTH_BUCKETS).nullable(),
    /** null = not checked (provider off or failed). */
    pwnedCount: z.number().int().min(0).max(2_000_000_000).nullable(),
    reuseGroup: tag96.nullable(),
    /** HMAC(household reuse key, password), only while the member holds the HRK (ADR 0019). */
    householdReuseTag: tag96.nullable().optional(),
    urlInsecure: z.boolean(),
    hasTotp: z.boolean(),
    hasPasskey: z.boolean(),
    pwModifiedAt: z.number().int().min(0).max(4_102_444_800_000).nullable(),
  })
  .strict();
export type DerivedEntry = z.infer<typeof derivedEntrySchema>;

export const importCreateSchema = z
  .object({
    sourceType: z.enum(IMPORT_SOURCES),
    via: z.enum(['web', 'cli']),
    entries: z.array(derivedEntrySchema).max(20_000),
    /** Counts the client computed while parsing (for the import summary). */
    skipped: z.number().int().min(0).max(1e6),
  })
  .strict();
export type ImportCreate = z.infer<typeof importCreateSchema>;

/** Re-import diff (ADR 0021): the merged vault before vs after an import. Counts only. */
const diffFlags = z.object({
  breached: z.number(),
  weak: z.number(),
  reused: z.number(),
  insecure: z.number(),
});
export const DIFF_FLAGS = ['breached', 'weak', 'reused', 'insecure'] as const;
export const importDiffSchema = z.object({
  /** The newest import that existed before this one (any source), null for the first. */
  previous: z.string().nullable(),
  added: z.number(),
  removed: z.number(),
  /** Same account, different password. */
  changed: z.number(),
  fixed: diffFlags,
  regressed: diffFlags,
});
export type ImportDiff = z.infer<typeof importDiffSchema>;

export const importSummarySchema = z.object({
  id: z.string(),
  sourceType: z.enum(IMPORT_SOURCES),
  via: z.enum(['web', 'cli']),
  importedAt: z.number(),
  entryCount: z.number(),
  summary: z.object({
    skipped: z.number(),
    weak: z.number(),
    pwned: z.number(),
    pwnedChecked: z.boolean(),
    reusedGroups: z.number(),
    reusedEntries: z.number(),
    insecure: z.number(),
    withTotp: z.number(),
    /** Absent on imports saved before diffing existed. */
    diff: importDiffSchema.optional(),
  }),
});
export type ImportSummary = z.infer<typeof importSummarySchema>;
export const importListSchema = z.object({ imports: z.array(importSummarySchema) });
export type ImportList = z.infer<typeof importListSchema>;

/** Merged view across imports (dedupe by domain + username index). */
export const vaultOverviewSchema = z.object({
  entries: z.number(),
  weak: z.number(),
  pwned: z.number(),
  pwnedChecked: z.boolean(),
  reusedGroups: z.array(z.object({ reuseGroup: z.string(), domains: z.array(z.string().nullable()) })),
  insecure: z.number(),
  duplicatesMerged: z.number(),
});
export type VaultOverview = z.infer<typeof vaultOverviewSchema>;

/** Client Secret wraps (ADR 0012). Opaque to the server. */
export const csWrapSchema = z.object({
  id: z.string(),
  kind: z.enum(['prf', 'passphrase', 'device']),
  credentialId: z.string().nullable(),
  salt: z.string().nullable(),
  wrapped: z.string(),
  createdAt: z.number(),
});
export type CsWrap = z.infer<typeof csWrapSchema>;
export const csWrapListSchema = z.object({ wraps: z.array(csWrapSchema) });
export const csWrapCreateSchema = z
  .object({
    kind: z.enum(['prf', 'passphrase']),
    credentialId: z.string().min(1).max(1024).nullable(),
    /** base64url, 16 bytes (passphrase only). */
    salt: z
      .string()
      .regex(/^[A-Za-z0-9_-]{22}$/)
      .nullable(),
    /** base64url of IV(12) || AES-GCM(32-byte CS) + tag(16) = 60 bytes. */
    wrapped: z.string().regex(/^[A-Za-z0-9_-]{80}$/),
  })
  .strict()
  .refine(
    (w) =>
      (w.kind === 'prf') === (w.credentialId !== null) && (w.kind === 'passphrase') === (w.salt !== null),
  );

export const PWNED_PREFIX_RE = /^[0-9A-F]{5}$/;
