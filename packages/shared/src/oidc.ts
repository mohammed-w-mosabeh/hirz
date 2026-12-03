import { z } from 'zod';

/** OIDC sign-in status (ADR 0038). `linked` is null when nobody is signed in. */
export const oidcStatusSchema = z.object({
  enabled: z.boolean(),
  name: z.string().nullable(),
  linked: z.boolean().nullable(),
  linkedAt: z.number().nullable(),
  lastUsedAt: z.number().nullable(),
});
export type OidcStatus = z.infer<typeof oidcStatusSchema>;
