import { z } from 'zod';

/**
 * Every external service Hirz can talk to (ADR 0009). The Privacy page renders this list and the egress
 * module enforces it, so disclosure and enforcement can't drift apart.
 * Strings: `providers.<id>.name`, `providers.<id>.purpose`, `providers.<id>.sends` (en + ar).
 */
export const PROVIDER_CATEGORIES = ['passwords', 'breaches', 'datasets', 'notifications'] as const;
export type ProviderCategory = (typeof PROVIDER_CATEGORIES)[number];

export interface ProviderDef {
  id: string;
  category: ProviderCategory;
  /** Exact hostnames this provider may reach. Empty when `userHost` is set. */
  hosts: readonly string[];
  /** Target host is typed by the user (notification servers); SSRF rules apply, no host allowlist. */
  userHost: boolean;
  /** API key: 'required' to enable, 'none' if the provider takes no key. */
  apiKey: 'required' | 'none';
  /** The provider receives personal identifiers (shown with emphasis on the Privacy page). */
  personal: boolean;
  /** Public terms / documentation page, shown on the Privacy page. */
  termsUrl: string;
}

export const PROVIDERS = [
  {
    id: 'pwned_passwords',
    category: 'passwords',
    hosts: ['api.pwnedpasswords.com'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://haveibeenpwned.com/API/v3#PwnedPasswords',
  },
  {
    id: 'hibp_catalog',
    category: 'breaches',
    hosts: ['haveibeenpwned.com'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://haveibeenpwned.com/API/v3#AllBreaches',
  },
  {
    id: 'hibp_account',
    category: 'breaches',
    hosts: ['haveibeenpwned.com'],
    userHost: false,
    apiKey: 'required',
    personal: true,
    termsUrl: 'https://haveibeenpwned.com/API/v3#BreachesForAccount',
  },
  {
    id: 'xposedornot',
    category: 'breaches',
    hosts: ['api.xposedornot.com'],
    userHost: false,
    apiKey: 'none',
    personal: true,
    termsUrl: 'https://xposedornot.com/api_doc',
  },
  {
    id: 'twofa_directory',
    category: 'datasets',
    hosts: ['api.2fa.directory'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://2fa.directory/api/',
  },
  {
    id: 'passkeys_directory',
    category: 'datasets',
    hosts: ['passkeys-api.2fa.directory'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://passkeys.2fa.directory/',
  },
  {
    id: 'ntfy',
    category: 'notifications',
    hosts: [],
    userHost: true,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://docs.ntfy.sh/publish/',
  },
  {
    id: 'webhook',
    category: 'notifications',
    hosts: [],
    userHost: true,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://hirz.dev/docs/notifications#webhook',
  },
  {
    // Operator-configured SMTP relay (ADR 0016); not reached through HTTP egress.
    id: 'email',
    category: 'notifications',
    hosts: [],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://hirz.dev/docs/notifications#email',
  },
  {
    id: 'telegram',
    category: 'notifications',
    hosts: ['api.telegram.org'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://core.telegram.org/bots/api',
  },
] as const satisfies readonly ProviderDef[];

export type ProviderId = (typeof PROVIDERS)[number]['id'];
export const PROVIDER_IDS = PROVIDERS.map((p) => p.id) as [ProviderId, ...ProviderId[]];

export function providerDef(id: string): ProviderDef | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

export const providerStatusSchema = z.object({
  id: z.enum(PROVIDER_IDS),
  category: z.enum(PROVIDER_CATEGORIES),
  hosts: z.array(z.string()),
  userHost: z.boolean(),
  apiKey: z.enum(['required', 'none']),
  personal: z.boolean(),
  termsUrl: z.string(),
  enabled: z.boolean(),
  hasKey: z.boolean(),
  lastUsedAt: z.number().nullable(),
  lastError: z.string().nullable(),
});
export type ProviderStatus = z.infer<typeof providerStatusSchema>;

export const providerListSchema = z.object({
  providers: z.array(providerStatusSchema),
  /** False in demo mode: no outbound calls at all. */
  egressEnabled: z.boolean(),
  /** An admin has reviewed the provider choices (onboarding step, PLAN §12). */
  reviewed: z.boolean(),
});
export type ProviderList = z.infer<typeof providerListSchema>;

export const providerUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    /** New API key; `null` removes it. Never returned by the API. */
    apiKey: z
      .string()
      .trim()
      .min(8)
      .max(256)
      .regex(/^[\x21-\x7e]+$/)
      .nullable()
      .optional(),
  })
  .strict();
