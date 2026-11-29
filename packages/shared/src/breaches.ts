import { z } from 'zod';

/** Identities & breaches API (PLAN §2.2, ADR 0011). */

export const IDENTITY_TYPES = ['email', 'phone'] as const;
export const BREACH_STATUSES = ['open', 'acknowledged', 'resolved'] as const;
export type BreachStatus = (typeof BREACH_STATUSES)[number];

/** Trim + lowercase. No provider-specific aliasing (ADR 0011). */
export const normalizeEmail = (v: string): string => v.trim().toLowerCase();

export const emailSchema = z
  .string()
  .trim()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'invalid email');

/** Keep a leading + and digits only; 6–15 digits (E.164 length). */
export const normalizePhone = (v: string): string => {
  const t = v.trim();
  return (t.startsWith('+') ? '+' : '') + t.replace(/\D/g, '');
};
export const phoneSchema = z
  .string()
  .trim()
  .max(32)
  .regex(/^\+?[0-9 ()./-]{6,30}$/, 'invalid phone')
  .refine((v) => /^\+?\d{6,15}$/.test(normalizePhone(v)), 'invalid phone');

const identityBase = {
  label: z.string().trim().max(80).optional(),
  monitor: z.boolean().default(true),
};
/** Phones are used by the account inventory (SMS SPOF, ADR 0013) and never sent to providers. */
export const identityCreateSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('email'), value: emailSchema, ...identityBase }).strict(),
  z.object({ type: z.literal('phone'), value: phoneSchema, ...identityBase }).strict(),
]);

export const identityUpdateSchema = z
  .object({
    label: z.string().trim().max(80).nullable().optional(),
    monitor: z.boolean().optional(),
  })
  .strict();

export const identitySchema = z.object({
  id: z.string(),
  type: z.enum(['email', 'phone', 'username']),
  value: z.string(),
  label: z.string().nullable(),
  monitor: z.boolean(),
  lastCheckedAt: z.number().nullable(),
  lastCheckProvider: z.string().nullable(),
  lastCheckError: z.string().nullable(),
  createdAt: z.number(),
  openBreaches: z.number(),
});
export type Identity = z.infer<typeof identitySchema>;

export const playbookStepSchema = z.object({ playbook: z.string(), step: z.string() });

export const userBreachSchema = z.object({
  id: z.string(),
  identityId: z.string(),
  status: z.enum(BREACH_STATUSES),
  firstSeen: z.number(),
  resolvedAt: z.number().nullable(),
  history: z.array(z.object({ status: z.string(), at: z.number() })),
  provider: z.string(),
  breach: z.object({
    name: z.string(),
    title: z.string(),
    domain: z.string().nullable(),
    breachDate: z.string().nullable(),
    addedDate: z.number().nullable(),
    pwnCount: z.number().nullable(),
    dataClasses: z.array(z.string()),
    flags: z.record(z.string(), z.boolean()),
    description: z.string().nullable(),
    /** Details are known (false for names reported by a provider but not in the catalog yet). */
    detailed: z.boolean(),
  }),
  /** Remediation playbooks for this breach, most important first. */
  playbooks: z.array(z.object({ key: z.string(), effortMinutes: z.number(), steps: z.array(z.string()) })),
});
export type UserBreach = z.infer<typeof userBreachSchema>;

export const identityListSchema = z.object({
  identities: z.array(identitySchema),
  /** Which provider checks would use now; null = none enabled. */
  checkProvider: z.enum(['hibp_account', 'xposedornot']).nullable(),
});
export type IdentityList = z.infer<typeof identityListSchema>;

export const breachListSchema = z.object({
  breaches: z.array(userBreachSchema),
  catalogSyncedAt: z.number().nullable(),
});
export type BreachList = z.infer<typeof breachListSchema>;

export const breachStatusUpdateSchema = z.object({ status: z.enum(BREACH_STATUSES) }).strict();

export const jobSchema = z.object({
  id: z.string(),
  kind: z.string(),
  status: z.enum(['queued', 'running', 'done', 'dead']),
  attempts: z.number(),
  maxAttempts: z.number(),
  lastError: z.string().nullable(),
  runAt: z.number(),
  createdAt: z.number(),
  finishedAt: z.number().nullable(),
});
export const jobListSchema = z.object({ jobs: z.array(jobSchema) });
export type JobList = z.infer<typeof jobListSchema>;
