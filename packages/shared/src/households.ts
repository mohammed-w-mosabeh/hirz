import { z } from 'zod';
import { displayNameSchema, handleSchema, localeSchema } from './api.ts';
import { accountDomainSchema, TIERS, TWOFA_METHODS } from './accounts.ts';
import { FINDING_KINDS, findingSchema, PILLARS, TASK_STATUSES, taskSchema } from './findings.ts';

/** Household (family) mode API (PLAN §2.10, ADR 0019). */

export const HOUSEHOLD_ROLES = ['admin', 'member', 'dependent'] as const;
export type HouseholdRole = (typeof HOUSEHOLD_ROLES)[number];
export const INVITE_TTL_MS = 7 * 24 * 3_600_000;

/** base64url of 32 random bytes. */
export const inviteTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** base64url X25519 public key (32 bytes) and sealed HRK (48-byte overhead + 32-byte key). */
export const boxPublicKeySchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const sealedHrkSchema = z.string().regex(/^[A-Za-z0-9_-]{107}$/);

export const householdNameSchema = z.string().trim().min(1).max(80);

export const householdCreateSchema = z.object({ name: householdNameSchema }).strict();
export const householdUpdateSchema = z.object({ name: householdNameSchema }).strict();

export const memberSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  role: z.enum(HOUSEHOLD_ROLES),
  shareDetails: z.boolean(),
  joinedAt: z.number(),
  /** Has a credential (passkey or password) — false while the invitee is still onboarding. */
  active: z.boolean(),
  boxPublicKey: z.string().nullable(),
  hasHrk: z.boolean(),
  /** Current total score (0..100) or null when the member has no data yet. */
  score: z.number().nullable(),
});
export type Member = z.infer<typeof memberSchema>;

export const inviteSchema = z.object({
  id: z.string(),
  role: z.enum(HOUSEHOLD_ROLES),
  nameHint: z.string().nullable(),
  emailed: z.boolean(),
  expiresAt: z.number(),
  createdAt: z.number(),
});
export type Invite = z.infer<typeof inviteSchema>;

export const householdSchema = z.object({
  id: z.string(),
  name: z.string(),
  myRole: z.enum(HOUSEHOLD_ROLES),
  myShareDetails: z.boolean(),
  /** The caller's own public key and sealed HRK (opened in the worker). */
  myBoxPublicKey: z.string().nullable(),
  mySealedHrk: z.string().nullable(),
  /** Entries in my current vault without a household tag while I hold the HRK (re-import hint). */
  myUntaggedEntries: z.number(),
  hrkRotationRecommended: z.boolean(),
  members: z.array(memberSchema),
  /** Pending invites; only listed for household admins. */
  invites: z.array(inviteSchema),
  /** MSP mode (ADR 0046): who the overview can be shared with, and whether it is. Null when off. */
  msp: z.object({ provider: z.string(), sharedAt: z.number().nullable() }).nullable(),
  score: z.object({
    /** Mean of members' totals (0..100), null when nobody has a score yet. */
    total: z.number().nullable(),
    /** Share of members with a score, percent. */
    coverage: z.number(),
  }),
});
export type Household = z.infer<typeof householdSchema>;
/** `household: null` when the user isn't in one; `canCreate` = instance admin not in a household. */
export const householdStateSchema = z.object({
  household: householdSchema.nullable(),
  canCreate: z.boolean(),
});
export type HouseholdState = z.infer<typeof householdStateSchema>;

export const inviteCreateSchema = z
  .object({
    role: z.enum(HOUSEHOLD_ROLES),
    nameHint: displayNameSchema.optional(),
    email: z.string().trim().email().max(254).optional(),
  })
  .strict();
/** The token is returned exactly once. */
export const inviteCreatedSchema = z.object({ invite: inviteSchema, url: z.string(), token: z.string() });
export type InviteCreated = z.infer<typeof inviteCreatedSchema>;

export const invitePreviewSchema = z.object({
  householdName: z.string(),
  role: z.enum(HOUSEHOLD_ROLES),
  invitedBy: z.string(),
  nameHint: z.string().nullable(),
});
export type InvitePreview = z.infer<typeof invitePreviewSchema>;

export const inviteAcceptSchema = z
  .object({
    /** Required for new users (no session); ignored when an existing signed-in user joins. */
    displayName: displayNameSchema.optional(),
    handle: handleSchema.optional(),
    locale: localeSchema.optional(),
    timezone: z.string().min(1).max(64).optional(),
    /** Dependents must acknowledge that household admins see their findings in detail. */
    acknowledgeDependent: z.boolean().optional(),
  })
  .strict();
export const inviteAcceptedSchema = z.object({
  userId: z.string(),
  householdId: z.string(),
  csrfToken: z.string(),
  /** True when a new user was created and still needs a credential. */
  needsCredential: z.boolean(),
});

export const memberUpdateSchema = z.object({ role: z.enum(HOUSEHOLD_ROLES) }).strict();
export const shareDetailsSchema = z.object({ shareDetails: z.boolean() }).strict();
export const boxKeySchema = z.object({ publicKey: boxPublicKeySchema }).strict();
/** `forKey`: the public key the HRK was sealed to (must still be the member's current key). */
export const hrkWrapSchema = z.object({ sealed: sealedHrkSchema, forKey: boxPublicKeySchema }).strict();

/** What a household admin sees about one member (ADR 0019 table). */
export const memberSummarySchema = z.object({
  member: memberSchema,
  /** detailed = dependent, or the member shares details. */
  detailed: z.boolean(),
  score: z.object({
    total: z.number().nullable(),
    coverage: z.number(),
    pillars: z.array(z.object({ pillar: z.enum(PILLARS), score: z.number().nullable() })),
  }),
  counts: z.array(z.object({ kind: z.enum(FINDING_KINDS), severity: z.number(), count: z.number() })),
  tasks: z.array(z.object({ kind: z.enum(FINDING_KINDS), status: z.enum(TASK_STATUSES) })),
  /** Only when detailed. */
  findings: z.array(findingSchema).nullable(),
  week: z.array(taskSchema).nullable(),
});
export type MemberSummary = z.infer<typeof memberSummarySchema>;

/** Shared household accounts (ADR 0019): what other members see — no notes, identities or recovery. */
export const sharedAccountSchema = z.object({
  id: z.string(),
  domain: z.string(),
  label: z.string(),
  tier: z.enum(TIERS),
  status: z.string(),
  ownerId: z.string(),
  ownerName: z.string(),
  effectiveMethods: z.array(z.enum(TWOFA_METHODS)),
  /** Manually entered accounts can move to another owner; imported ones stay with their vault. */
  reassignable: z.boolean(),
});
export type SharedAccount = z.infer<typeof sharedAccountSchema>;
export const sharedAccountListSchema = z.object({ accounts: z.array(sharedAccountSchema) });
export type SharedAccountList = z.infer<typeof sharedAccountListSchema>;
export const sharedAccountCreateSchema = z
  .object({
    domain: accountDomainSchema,
    label: z.string().trim().min(1).max(80).optional(),
    tier: z.enum(TIERS).optional(),
    ownerId: z.string().min(1).max(64),
    twofaMethods: z
      .array(z.enum(TWOFA_METHODS))
      .max(TWOFA_METHODS.length)
      .transform((m) => [...new Set(m)])
      .default([]),
  })
  .strict();
export const sharedAccountUpdateSchema = z.object({ ownerId: z.string().min(1).max(64) }).strict();
