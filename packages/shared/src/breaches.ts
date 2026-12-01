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
  // Own handles for the username-exposure check (ADR 0034); never sent to breach providers.
  z
    .object({
      type: z.literal('username'),
      value: z
        .string()
        .trim()
        .transform((v) => v.replace(/^@/, ''))
        .pipe(z.string().regex(/^[A-Za-z0-9._-]{1,39}$/, 'invalid username')),
      label: identityBase.label,
    })
    .strict(),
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
  /** Infostealer check (ADR 0023). */
  stealerCheckedAt: z.number().nullable(),
  stealerCheckProvider: z.string().nullable(),
  stealerCheckError: z.string().nullable(),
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
  /** An infostealer provider is on (which one depends on the address, ADR 0023). */
  stealerCheck: z.boolean(),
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

/** Infostealer hits (ADR 0023). Device details are what the provider reported, decrypted for the owner. */
export const infostealerHitSchema = z.object({
  id: z.string(),
  identityId: z.string(),
  provider: z.enum(['hibp_stealer', 'hudson_rock']),
  status: z.enum(BREACH_STATUSES),
  observedAt: z.number().nullable(),
  firstSeen: z.number(),
  changedAt: z.number(),
  history: z.array(z.object({ status: z.string(), at: z.number() })),
  /** Websites whose logins were captured (HIBP), each matched to your account inventory. */
  sites: z.array(z.object({ domain: z.string(), accountId: z.string().nullable() })),
  os: z.string().nullable(),
  computerName: z.string().nullable(),
  services: z.object({ corporate: z.number().nullable(), user: z.number().nullable() }).nullable(),
});
export type InfostealerHit = z.infer<typeof infostealerHitSchema>;
export const infostealerHitListSchema = z.object({ hits: z.array(infostealerHitSchema) });
export type InfostealerHitList = z.infer<typeof infostealerHitListSchema>;

/** HIBP domain search (ADR 0023, admin only). Aliases are the part before the @. */
export const hibpDomainSchema = z.object({
  domain: z.string(),
  checkedAt: z.number().nullable(),
  error: z.string().nullable(),
  breaches: z.array(z.object({ alias: z.string(), names: z.array(z.string()) })),
  stealer: z.array(z.object({ alias: z.string(), sites: z.array(z.string()) })).nullable(),
});
export type HibpDomain = z.infer<typeof hibpDomainSchema>;
export const hibpDomainListSchema = z.object({
  enabled: z.boolean(),
  stealerEnabled: z.boolean(),
  domains: z.array(hibpDomainSchema),
});
export type HibpDomainList = z.infer<typeof hibpDomainListSchema>;
