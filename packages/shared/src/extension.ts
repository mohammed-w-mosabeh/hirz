import { z } from 'zod';
import { TIERS, TWOFA_METHODS } from './accounts.ts';

/**
 * Browser extension digest (ADR 0047): everything the extension needs to judge a site locally, so the
 * pages a user visits never reach the server. Public site data plus the user's own accounts, minimal.
 */
export const extensionDigestSchema = z.object({
  generatedAt: z.number(),
  /** 2FA Directory: domain → methods it offers. */
  twofa: z.record(z.string(), z.array(z.string())),
  /** Passkeys Directory: domain → how passkeys can be used there. */
  passkeys: z.record(z.string(), z.enum(['passwordless', 'mfa'])),
  /** The user's active accounts: domain, importance and the 2FA they have (no labels, notes, ids). */
  accounts: z.array(
    z.object({
      domain: z.string(),
      tier: z.enum(TIERS),
      methods: z.array(z.enum(TWOFA_METHODS)),
    }),
  ),
});
export type ExtensionDigest = z.infer<typeof extensionDigestSchema>;
