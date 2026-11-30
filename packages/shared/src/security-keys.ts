import { z } from 'zod';

/** Security key and passkey provider inventory (PLAN §2.3, ADR 0022). */

export const KEY_KINDS = ['hardware', 'passkey_provider'] as const;
export type KeyKind = (typeof KEY_KINDS)[number];
export const MAX_SECURITY_KEYS = 50;

const label = z.string().trim().min(1).max(80);
const model = z.string().trim().max(80);
/** Where the key is kept (a place, never a secret). Encrypted at rest. */
const location = z.string().trim().max(120);

export const securityKeyCreateSchema = z
  .object({
    kind: z.enum(KEY_KINDS),
    label,
    model: model.optional(),
    location: location.optional(),
    accountIds: z.array(z.string().min(1).max(64)).max(5000).optional(),
  })
  .strict();
export type SecurityKeyCreate = z.infer<typeof securityKeyCreateSchema>;

export const securityKeyUpdateSchema = z
  .object({ label: label.optional(), model: model.optional(), location: location.optional() })
  .strict();
export type SecurityKeyUpdate = z.infer<typeof securityKeyUpdateSchema>;

export const keyEnrollmentsSchema = z
  .object({ accountIds: z.array(z.string().min(1).max(64)).max(5000) })
  .strict();

export const securityKeySchema = z.object({
  id: z.string(),
  kind: z.enum(KEY_KINDS),
  label: z.string(),
  model: z.string(),
  location: z.string(),
  /** Accounts this key is enrolled on (the caller's own). */
  accountIds: z.array(z.string()),
  addedAt: z.number(),
  updatedAt: z.number(),
});
export type SecurityKey = z.infer<typeof securityKeySchema>;
export const securityKeyListSchema = z.object({ keys: z.array(securityKeySchema) });
export type SecurityKeyList = z.infer<typeof securityKeyListSchema>;
