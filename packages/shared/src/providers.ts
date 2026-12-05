import { z } from 'zod';
import { USERNAME_SITE_HOSTS } from './usernames.ts';
import { WEB_PUSH_HOSTS } from './notifications.ts';
import { pluginErrorSchema, pluginInfoSchema } from './plugins.ts';

/**
 * Every external service Hirz can talk to (ADR 0009). The Privacy page renders this list and the egress
 * module enforces it, so disclosure and enforcement can't drift apart.
 * Strings: `providers.<id>.name`, `providers.<id>.purpose`, `providers.<id>.sends` (en + ar).
 */
export const PROVIDER_CATEGORIES = [
  'passwords',
  'breaches',
  'datasets',
  'network',
  'notifications',
  'accounts',
] as const;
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
  /** Terms checked against the provider's current pages (docs/third-party.md); shown when false. */
  termsVerified: boolean;
  /** Reuses another provider's API key (ADR 0023): enabling needs that key, egress reads it from there. */
  keyFrom?: string;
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
    termsVerified: true,
  },
  {
    id: 'hibp_catalog',
    category: 'breaches',
    hosts: ['haveibeenpwned.com'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://haveibeenpwned.com/API/v3#AllBreaches',
    termsVerified: true,
  },
  {
    id: 'hibp_account',
    category: 'breaches',
    hosts: ['haveibeenpwned.com'],
    userHost: false,
    apiKey: 'required',
    personal: true,
    termsUrl: 'https://haveibeenpwned.com/API/v3#BreachesForAccount',
    termsVerified: true,
  },
  {
    id: 'xposedornot',
    category: 'breaches',
    hosts: ['api.xposedornot.com'],
    userHost: false,
    apiKey: 'none',
    personal: true,
    termsUrl: 'https://xposedornot.com/api_doc',
    termsVerified: false,
  },
  {
    // Stealer logs by email (ADR 0023): addresses on the HIBP account's verified domains only. Pro plan.
    id: 'hibp_stealer',
    category: 'breaches',
    hosts: ['haveibeenpwned.com'],
    userHost: false,
    apiKey: 'none',
    keyFrom: 'hibp_account',
    personal: true,
    termsUrl: 'https://haveibeenpwned.com/API/v3#StealerLogs',
    termsVerified: true,
  },
  {
    // Domain search for the operator's verified domains (ADR 0023, admin only).
    id: 'hibp_domains',
    category: 'breaches',
    hosts: ['haveibeenpwned.com'],
    userHost: false,
    apiKey: 'none',
    keyFrom: 'hibp_account',
    personal: true,
    termsUrl: 'https://haveibeenpwned.com/API/v3#BreachesForDomain',
    termsVerified: true,
  },
  {
    // Free infostealer lookup (ADR 0023). Terms could not be verified: off by default, flagged in the UI.
    id: 'hudson_rock',
    category: 'breaches',
    hosts: ['cavalier.hudsonrock.com'],
    userHost: false,
    apiKey: 'none',
    personal: true,
    termsUrl: 'https://www.hudsonrock.com/free-tools',
    termsVerified: false,
  },
  {
    id: 'twofa_directory',
    category: 'datasets',
    hosts: ['api.2fa.directory'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://2fa.directory/api/',
    termsVerified: true,
  },
  {
    id: 'passkeys_directory',
    category: 'datasets',
    hosts: ['passkeys-api.2fa.directory'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://passkeys.2fa.directory/',
    termsVerified: true,
  },
  {
    // Account deletion links (ADR 0028). Repository is MIT; the data file isn't named in it, so unverified.
    id: 'justdeleteme',
    category: 'datasets',
    hosts: ['raw.githubusercontent.com'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://github.com/jdm-contrib/jdm/blob/master/LICENSE',
    termsVerified: false,
  },
  {
    // MAC vendor names (ADR 0024 amendment 2.6b). Fetched weekly; registry reuse terms unclear, so not bundled.
    id: 'oui_manuf',
    category: 'datasets',
    hosts: ['www.wireshark.org'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://www.wireshark.org/download/automated/data/manuf',
    termsVerified: false,
  },
  {
    // The server itself tests a household's public IPv4 for open TCP ports (ADR 0024 amendment 2.6e).
    // Raw TCP connects, not HTTP egress; only to an address an agent connected from, after consent.
    id: 'outside_check',
    category: 'network',
    hosts: [],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://github.com/mohammed-w-mosabeh/hirz/blob/main/docs/agent.md#check-from-outside',
    termsVerified: true,
  },
  {
    // Username exposure (ADR 0034): profile lookups of the user's own handles on a fixed site list.
    id: 'username_check',
    category: 'accounts',
    hosts: USERNAME_SITE_HOSTS,
    userHost: false,
    apiKey: 'none',
    personal: true,
    termsUrl: 'https://github.com/sherlock-project/sherlock',
    termsVerified: true,
  },
  {
    // California data broker registry (ADR 0033): public CSV from CalPrivacy, weekly. Terms: ca.gov
    // Conditions of Use not checked, so it's fetched at runtime and not bundled.
    id: 'ca_broker_registry',
    category: 'datasets',
    hosts: ['cppa.ca.gov'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://cppa.ca.gov/data_broker_registry/',
    termsVerified: false,
  },
  {
    // One-shot GitHub key check (ADR 0032): the user's own token, used for the request and dropped.
    id: 'github_api',
    category: 'accounts',
    hosts: ['api.github.com'],
    userHost: false,
    apiKey: 'none',
    personal: true,
    termsUrl: 'https://docs.github.com/en/rest/users/keys',
    termsVerified: true,
  },
  {
    // Self-hosted services check (ADR 0031): GET-only reads of containers and images through the
    // operator's read-only Docker socket proxy (HIRZ_DOCKER_PROXY_URL). Nothing leaves the host.
    id: 'docker_proxy',
    category: 'network',
    hosts: [],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://github.com/mohammed-w-mosabeh/hirz/blob/main/docs/services.md',
    termsVerified: true,
  },
  {
    // DNS (and in 2.7b HTTPS/RDAP/TLS) checks of the user's own domains (ADR 0025). The operator's
    // resolver answers DNS; HTTPS goes only to hosts of the registered domains.
    id: 'domain_checks',
    category: 'network',
    hosts: [],
    userHost: true,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://github.com/mohammed-w-mosabeh/hirz/blob/main/docs/domains.md',
    termsVerified: true,
  },
  {
    // Registration expiry and registrar lock (ADR 0025 amendment 2.7b). The registry's RDAP server
    // comes from IANA's bootstrap file, so the host isn't fixed; HTTPS and SSRF rules still apply.
    id: 'rdap',
    category: 'network',
    hosts: [],
    userHost: true,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://data.iana.org/rdap/dns.json',
    termsVerified: true,
  },
  {
    // Lookalike monitoring (ADR 0025 amendment 2.7c): DNS lookups of permutations of the watched names.
    id: 'lookalike_watch',
    category: 'network',
    hosts: [],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://github.com/mohammed-w-mosabeh/hirz/blob/main/docs/domains.md#lookalikes',
    termsVerified: true,
  },
  {
    id: 'ntfy',
    category: 'notifications',
    hosts: [],
    userHost: true,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://docs.ntfy.sh/publish/',
    termsVerified: true,
  },
  {
    id: 'webhook',
    category: 'notifications',
    hosts: [],
    userHost: true,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://github.com/mohammed-w-mosabeh/hirz/blob/main/docs/notifications.md#webhook',
    termsVerified: true,
  },
  {
    // Operator-configured SMTP relay (ADR 0016); not reached through HTTP egress.
    id: 'email',
    category: 'notifications',
    hosts: [],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://github.com/mohammed-w-mosabeh/hirz/blob/main/docs/notifications.md#email',
    termsVerified: true,
  },
  {
    // Self-hosted Gotify server (ADR 0016 amendment).
    id: 'gotify',
    category: 'notifications',
    hosts: [],
    userHost: true,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://gotify.net/docs/pushmsg',
    termsVerified: true,
  },
  {
    id: 'discord',
    category: 'notifications',
    hosts: ['discord.com', 'discordapp.com'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://discord.com/developers/docs/resources/webhook',
    termsVerified: true,
  },
  {
    id: 'slack',
    category: 'notifications',
    hosts: ['hooks.slack.com'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://api.slack.com/messaging/webhooks',
    termsVerified: true,
  },
  {
    // The user's Matrix homeserver (client-server API, send event).
    id: 'matrix',
    category: 'notifications',
    hosts: [],
    userHost: true,
    apiKey: 'none',
    personal: false,
    termsUrl:
      'https://spec.matrix.org/latest/client-server-api/#put_matrixclientv3roomsroomidsendeventtypetxnid',
    termsVerified: true,
  },
  {
    // Browser push services relaying end-to-end encrypted alerts to installed apps (ADR 0048).
    id: 'webpush',
    category: 'notifications',
    hosts: WEB_PUSH_HOSTS,
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://www.rfc-editor.org/rfc/rfc8030',
    termsVerified: false,
  },
  {
    id: 'telegram',
    category: 'notifications',
    hosts: ['api.telegram.org'],
    userHost: false,
    apiKey: 'none',
    personal: false,
    termsUrl: 'https://core.telegram.org/bots/api',
    termsVerified: true,
  },
] as const satisfies readonly ProviderDef[];

export type ProviderId = (typeof PROVIDERS)[number]['id'];
export const PROVIDER_IDS = PROVIDERS.map((p) => p.id) as [ProviderId, ...ProviderId[]];

export function providerDef(id: string): ProviderDef | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

export const providerStatusSchema = z.object({
  /** A built-in id, or `plugin:<id>` (ADR 0044). */
  id: z.string(),
  category: z.enum(PROVIDER_CATEGORIES),
  hosts: z.array(z.string()),
  userHost: z.boolean(),
  apiKey: z.enum(['required', 'none']),
  personal: z.boolean(),
  termsUrl: z.string(),
  termsVerified: z.boolean(),
  /** The provider whose key this one uses, if any. */
  keyFrom: z.string().nullable(),
  enabled: z.boolean(),
  hasKey: z.boolean(),
  lastUsedAt: z.number().nullable(),
  lastError: z.string().nullable(),
  /** Set for a plugin provider: its own strings, since the catalog has none (ADR 0044). */
  plugin: pluginInfoSchema.nullable(),
});
export type ProviderStatus = z.infer<typeof providerStatusSchema>;

export const providerListSchema = z.object({
  providers: z.array(providerStatusSchema),
  /** False in demo mode: no outbound calls at all. */
  egressEnabled: z.boolean(),
  /** An admin has reviewed the provider choices (onboarding step, PLAN §12). */
  reviewed: z.boolean(),
  /** Plugin manifests that failed to load; admins only (ADR 0044). */
  pluginErrors: z.array(pluginErrorSchema).optional(),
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
