import { z } from 'zod';
import { displayNameSchema } from './api.ts';
import { FINDING_KINDS } from './findings.ts';
import { householdNameSchema, inviteSchema } from './households.ts';

/** Pro / MSP mode: client workspaces and branded reports (ADR 0046). */

export const MSP_LOGO_MAX_BYTES = 64 * 1024;
export const MSP_LOGO_TYPES = ['image/png', 'image/jpeg'] as const;
export const SEVERITY_BANDS = ['critical', 'high', 'medium', 'low'] as const;
export type SeverityBand = (typeof SEVERITY_BANDS)[number];

/** Severity on the 0–10 scale → band (ADR 0046). */
export const severityBand = (s: number): SeverityBand =>
  s >= 9 ? 'critical' : s >= 7 ? 'high' : s >= 4 ? 'medium' : 'low';

const accentSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const brandingSchema = z.object({
  name: z.string(),
  contact: z.string().nullable(),
  accent: accentSchema.nullable(),
  /** `data:image/png;base64,…` or JPEG; never SVG. */
  logo: z.string().nullable(),
});
export type Branding = z.infer<typeof brandingSchema>;

/** What every signed-in user gets: null while MSP mode is off. */
export const brandingStateSchema = z.object({ branding: brandingSchema.nullable() });
export type BrandingState = z.infer<typeof brandingStateSchema>;

export const mspSettingsSchema = z.object({ enabled: z.boolean(), branding: brandingSchema });
export type MspSettings = z.infer<typeof mspSettingsSchema>;

export const mspUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    name: z.string().trim().min(1).max(80).optional(),
    contact: z.string().trim().max(160).nullable().optional(),
    accent: accentSchema.nullable().optional(),
  })
  .strict();

export const mspLogoSchema = z
  .object({
    type: z.enum(MSP_LOGO_TYPES),
    /** base64 of the file. */
    data: z
      .string()
      .max(Math.ceil(MSP_LOGO_MAX_BYTES / 3) * 4 + 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();

export const workspaceOverviewSchema = z.object({
  score: z.object({ total: z.number().nullable(), coverage: z.number() }),
  /** Nightly household snapshots, oldest first (0..100). */
  trend: z.array(z.object({ date: z.string(), total: z.number().nullable() })),
  /** Open findings summed over members. */
  severity: z.object({ critical: z.number(), high: z.number(), medium: z.number(), low: z.number() }),
  topKinds: z.array(z.object({ kind: z.enum(FINDING_KINDS), count: z.number() })),
});
export type WorkspaceOverview = z.infer<typeof workspaceOverviewSchema>;

export const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.number(),
  members: z.number(),
  /** Members who finished onboarding (have a credential). */
  activeMembers: z.number(),
  hasAdmin: z.boolean(),
  /** The pending first-admin invite, while no admin has joined. */
  adminInvite: inviteSchema.nullable(),
  /** When a household admin turned sharing on; null = not shared. */
  sharedAt: z.number().nullable(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const workspaceListSchema = z.object({ workspaces: z.array(workspaceSchema) });
export type WorkspaceList = z.infer<typeof workspaceListSchema>;

export const workspaceReportSchema = z.object({
  workspace: workspaceSchema,
  overview: workspaceOverviewSchema,
  generatedAt: z.number(),
});
export type WorkspaceReport = z.infer<typeof workspaceReportSchema>;

export const workspaceCreateSchema = z
  .object({ name: householdNameSchema, adminNameHint: displayNameSchema.optional() })
  .strict();
export const workspaceInviteSchema = z.object({ adminNameHint: displayNameSchema.optional() }).strict();
export const workspaceInvitedSchema = z.object({
  workspace: workspaceSchema,
  url: z.string(),
  token: z.string(),
});

export const householdMspShareSchema = z.object({ share: z.boolean() }).strict();
