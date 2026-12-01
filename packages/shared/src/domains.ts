import { z } from 'zod';
import { accountDomainSchema } from './accounts.ts';

/** Owned domains and their checks (PLAN §2.7, ADR 0025). */

export const MAX_DOMAINS = 20;
export const MAX_SUBDOMAINS = 20;

const hostname = accountDomainSchema;
const selector = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9._-]{0,62})$/, 'invalid selector');

export const domainCreateSchema = z.object({ name: hostname }).strict();
export const domainUpdateSchema = z
  .object({
    dkimSelectors: z.array(selector).max(10).optional(),
    /** Extra hosts to watch for dangling CNAMEs; each must be under the domain. */
    subdomains: z.array(hostname).max(MAX_SUBDOMAINS).optional(),
  })
  .strict();

export const domainChecksSchema = z.object({
  at: z.number(),
  /** The domain has NS records (is delegated). */
  resolves: z.boolean(),
  /** Has MX records other than a null MX: it receives mail. */
  mail: z.boolean(),
  spf: z.object({
    status: z.enum(['missing', 'multiple', 'permissive', 'softfail', 'ok']),
    record: z.string().nullable(),
  }),
  dmarc: z.object({
    status: z.enum(['missing', 'invalid', 'none', 'quarantine', 'reject']),
    record: z.string().nullable(),
  }),
  dkim: z.object({ found: z.array(z.string()), checked: z.array(z.string()), userSelectors: z.boolean() }),
  mtaSts: z.boolean(),
  tlsRpt: z.boolean(),
  caa: z.boolean(),
  /** A DS record at the parent (signed delegation); null = couldn't tell. */
  dnssec: z.boolean().nullable(),
  /** Hosts whose CNAME points at a name that doesn't exist (takeover risk). */
  dangling: z.array(z.string()),
  /** Lookups that failed (SERVFAIL / timeout): their checks are unknown, not failed. */
  errors: z.array(z.string()),
  /** RDAP, TLS and HTTPS (amendment 2.7b); absent on checks from before it. */
  web: z
    .object({
      /** null = RDAP off, unsupported for the TLD, or failed. */
      rdap: z.object({ expiresAt: z.number().nullable(), transferLock: z.boolean().nullable() }).nullable(),
      tls: z.array(
        z.object({
          host: z.string(),
          valid: z.boolean(),
          error: z.string().nullable(),
          validTo: z.number().nullable(),
          protocol: z.string().nullable(),
        }),
      ),
      hsts: z.boolean().nullable(),
      securityTxt: z.boolean().nullable(),
      mtaStsMode: z.enum(['enforce', 'testing', 'none', 'missing']).nullable(),
    })
    .optional(),
});
export type DomainChecks = z.infer<typeof domainChecksSchema>;

export const domainSchema = z.object({
  id: z.string(),
  ownerType: z.enum(['user', 'household']),
  name: z.string(),
  dkimSelectors: z.array(z.string()),
  subdomains: z.array(z.string()),
  canManage: z.boolean(),
  checks: domainChecksSchema.nullable(),
  createdAt: z.number(),
});
export type Domain = z.infer<typeof domainSchema>;
export const domainListSchema = z.object({
  domains: z.array(domainSchema),
  /** The domain_checks provider is on (else nothing is checked). */
  checksEnabled: z.boolean(),
});
export type DomainList = z.infer<typeof domainListSchema>;

/** A registered lookalike of a watched name (amendment 2.7c). */
export const lookalikeHitSchema = z.object({
  id: z.string(),
  target: z.string(),
  candidate: z.string(),
  technique: z.string(),
  hasA: z.boolean(),
  hasMx: z.boolean(),
  firstSeen: z.number(),
  lastSeen: z.number(),
});
export type LookalikeHit = z.infer<typeof lookalikeHitSchema>;
export const lookalikeListSchema = z.object({
  hits: z.array(lookalikeHitSchema),
  /** The lookalike_watch provider is on. */
  enabled: z.boolean(),
});
export const providerWatchSchema = z.object({
  enabled: z.boolean(),
  /** Critical account domains that are watched (at most 10). */
  targets: z.array(z.string()),
  hits: z.array(lookalikeHitSchema),
  providerOn: z.boolean(),
});
export const providerWatchUpdateSchema = z.object({ enabled: z.boolean() }).strict();
