import { z } from 'zod';
import type { ProviderDef } from './providers.ts';

/**
 * Declarative provider plugins (ADR 0044): a JSON manifest, never code. A plugin becomes a provider with the
 * id `plugin:<id>`, off by default, behind the same egress allowlist and key storage as built-in providers.
 */
export const PLUGIN_PREFIX = 'plugin:';
export type PluginProviderId = `plugin:${string}`;
export const PLUGIN_KINDS = ['breach_account'] as const;
export const PLUGIN_MAX_FILES = 32;
export const PLUGIN_MAX_BYTES = 64 * 1024;

const text = (max: number) =>
  z
    .object({ en: z.string().trim().min(1).max(max), ar: z.string().trim().min(1).max(max).optional() })
    .strict();

/** A public DNS name: at least two labels, no IP literals, no local-only suffixes. */
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOST_RE = new RegExp(`^(?:${LABEL}\\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$`);
const LOCAL_SUFFIX = /(^|\.)(localhost|local|internal|lan|home|arpa|localdomain)$/;
export const pluginHost = z
  .string()
  .max(253)
  .refine((h) => HOST_RE.test(h) && !LOCAL_SUFFIX.test(h), 'must be a public hostname');

/** `breaches[].name`, `[].Name`, `breaches[][]`: field names and `[]` (every element). */
export const PLUGIN_PATH_RE =
  /^(?:\[\])*(?:[A-Za-z_][A-Za-z0-9_]{0,63}(?:\[\])*)?(?:\.[A-Za-z_][A-Za-z0-9_]{0,63}(?:\[\])*)*$/;
const HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;
const FORBIDDEN_HEADERS = new Set([
  'host',
  'cookie',
  'connection',
  'content-length',
  'transfer-encoding',
  'user-agent',
  'proxy-authorization',
]);
const PLACEHOLDER_RE = /\{([A-Za-z]+)\}/g;
const placeholders = (s: string) => [...s.matchAll(PLACEHOLDER_RE)].map((m) => m[1]!);

export const pluginManifestSchema = z
  .object({
    hirzPlugin: z.literal(1),
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}$/),
    kind: z.enum(PLUGIN_KINDS),
    name: text(80),
    purpose: text(300),
    sends: text(300),
    hosts: z.array(pluginHost).min(1).max(4),
    termsUrl: z.url({ protocol: /^https$/ }).max(500),
    apiKey: z.enum(['required', 'none']),
    /** Minimum spacing between calls. */
    rateLimitMs: z.number().int().min(250).max(60_000).default(1_000),
    request: z
      .object({
        /** https URL on one of `hosts`; `{email}` once, in the path or query (URL-encoded when sent). */
        url: z.string().max(500),
        /** Values may use `{apiKey}`. */
        headers: z.record(z.string(), z.string().max(300)).default({}),
      })
      .strict(),
    response: z
      .object({
        /** Statuses that mean "not in any breach". */
        notFound: z.array(z.number().int().min(200).max(599)).max(5).default([404]),
        /** Where the breach names are in the JSON body (see PLUGIN_PATH_RE). */
        breachNames: z.string().min(1).max(200).regex(PLUGIN_PATH_RE),
      })
      .strict(),
  })
  .strict()
  .superRefine((m, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    const urlVars = placeholders(m.request.url);
    if (urlVars.filter((v) => v === 'email').length !== 1 || urlVars.some((v) => v !== 'email'))
      issue(['request', 'url'], 'needs {email} exactly once and no other placeholder');
    let url: URL | undefined;
    try {
      url = new URL(m.request.url.replace('{email}', 'x'));
    } catch {
      issue(['request', 'url'], 'not a URL');
    }
    if (url) {
      const host = url.hostname.toLowerCase();
      if (url.protocol !== 'https:') issue(['request', 'url'], 'must be https');
      if (url.username || url.password) issue(['request', 'url'], 'no credentials in the URL');
      if (url.port !== '' && url.port !== '443') issue(['request', 'url'], 'only port 443');
      if (!m.hosts.includes(host)) issue(['request', 'url'], 'host must be listed in hosts');
      // `{email}` may only sit in the path or query, never in the host.
      const at = m.request.url.indexOf('{email}');
      if (at >= 0 && at < m.request.url.indexOf('/', 'https://'.length))
        issue(['request', 'url'], '{email} in the host');
      if (m.request.url.indexOf('/', 'https://'.length) < 0) issue(['request', 'url'], 'needs a path');
    }
    let keyUsed = false;
    const headers = Object.entries(m.request.headers);
    if (headers.length > 8) issue(['request', 'headers'], 'at most 8 headers');
    for (const [name, value] of headers) {
      if (!HEADER_RE.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase()))
        issue(['request', 'headers', name], 'header not allowed');
      if (/[\r\n]/.test(value)) issue(['request', 'headers', name], 'no line breaks');
      const vars = placeholders(value);
      if (vars.some((v) => v !== 'apiKey')) issue(['request', 'headers', name], 'only {apiKey} may be used');
      if (vars.length) keyUsed = true;
    }
    if (m.apiKey === 'required' && !keyUsed)
      issue(['request', 'headers'], 'apiKey "required" needs {apiKey} in a header');
    if (m.apiKey === 'none' && keyUsed) issue(['request', 'headers'], '{apiKey} used but apiKey is "none"');
  });
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

export const pluginProviderId = (m: Pick<PluginManifest, 'id'>): PluginProviderId =>
  `${PLUGIN_PREFIX}${m.id}`;
export const isPluginProviderId = (id: string): id is PluginProviderId => id.startsWith(PLUGIN_PREFIX);

/** The provider a plugin becomes. Breach lookups send an email address: always personal. */
export function pluginProviderDef(m: PluginManifest): ProviderDef {
  return {
    id: pluginProviderId(m),
    category: 'breaches',
    hosts: [...m.hosts],
    userHost: false,
    apiKey: m.apiKey,
    personal: true,
    termsUrl: m.termsUrl,
    termsVerified: false,
  };
}

export const pluginInfoSchema = z.object({
  kind: z.enum(PLUGIN_KINDS),
  name: text(80),
  purpose: text(300),
  sends: text(300),
});
export type PluginInfo = z.infer<typeof pluginInfoSchema>;

/** A manifest that failed to load: the file name and the first problem (admins only). */
export const pluginErrorSchema = z.object({ file: z.string(), error: z.string() });
export type PluginError = z.infer<typeof pluginErrorSchema>;
