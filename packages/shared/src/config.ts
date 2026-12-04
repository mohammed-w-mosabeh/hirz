import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const durationSeconds = z.coerce.number().int().positive();

export const configSchema = z
  .object({
    HIRZ_PUBLIC_URL: z
      .url({ protocol: /^https?$/, error: 'must be an absolute http(s) URL, e.g. https://hirz.example.com' })
      .transform((u) => u.replace(/\/+$/, '')),
    HIRZ_MASTER_KEY: z.string().min(1).optional(),
    HIRZ_MASTER_KEY_FILE: z.string().min(1).optional(),
    HIRZ_DATA_DIR: z.string().min(1).default('/data'),
    HIRZ_PLUGIN_DIR: z.string().min(1).optional(),
    HIRZ_DB_URL: z
      .string()
      .refine((v) => v.startsWith('sqlite:') || /^postgres(ql)?:\/\//.test(v), {
        error: 'must start with sqlite: or postgres://',
      })
      .optional(),
    HIRZ_HOST: z.string().default('0.0.0.0'),
    HIRZ_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    HIRZ_TRUST_PROXY: z.string().default('false'),
    HIRZ_LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    HIRZ_DEMO_MODE: bool.default(false),
    HIRZ_UPDATE_CHECK: bool.default(false),
    HIRZ_SESSION_IDLE_SECONDS: durationSeconds.default(7 * 24 * 3600),
    HIRZ_SESSION_ABSOLUTE_SECONDS: durationSeconds.default(30 * 24 * 3600),
    HIRZ_WEB_DIR: z.string().min(1).optional(),
    HIRZ_REPORTS_URL: z.url().optional(),
    /** Read-only Docker socket proxy for the self-hosted services check (ADR 0031). */
    HIRZ_DOCKER_PROXY_URL: z.url({ protocol: /^https?$/ }).optional(),
    HIRZ_SETUP_TOKEN: z.string().min(8).max(128).optional(),
    /** OIDC sign-in (ADR 0038): Authelia, Authentik, Keycloak… */
    // Kept exactly as given: the discovery document's issuer must match it (Authentik's ends in "/").
    HIRZ_OIDC_ISSUER: z.url({ protocol: /^https?$/ }).optional(),
    HIRZ_OIDC_CLIENT_ID: z.string().min(1).max(256).optional(),
    HIRZ_OIDC_CLIENT_SECRET: z.string().min(1).max(1024).optional(),
    HIRZ_OIDC_CLIENT_SECRET_FILE: z.string().min(1).optional(),
    HIRZ_OIDC_TOKEN_AUTH: z
      .enum(['client_secret_basic', 'client_secret_post'])
      .default('client_secret_basic'),
    HIRZ_OIDC_NAME: z.string().min(1).max(40).default('SSO'),
    HIRZ_SMTP_HOST: z.string().min(1).max(253).optional(),
    HIRZ_SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    HIRZ_SMTP_SECURE: z.enum(['starttls', 'tls', 'none']).default('starttls'),
    HIRZ_SMTP_USER: z.string().min(1).max(256).optional(),
    HIRZ_SMTP_PASSWORD: z.string().min(1).max(512).optional(),
    HIRZ_SMTP_PASSWORD_FILE: z.string().min(1).optional(),
    HIRZ_SMTP_FROM: z.string().min(3).max(320).optional(),
    HIRZ_BACKUP_DIR: z.string().min(1).optional(),
    HIRZ_BACKUP_PASSPHRASE: z.string().min(12).max(1024).optional(),
    HIRZ_BACKUP_PASSPHRASE_FILE: z.string().min(1).optional(),
    HIRZ_BACKUP_RECIPIENT: z
      .string()
      .regex(/^age1[0-9a-z]{20,2000}$/, 'must be an age recipient (age1…)')
      .optional(),
    HIRZ_BACKUP_IDENTITY_FILE: z.string().min(1).optional(),
    HIRZ_BACKUP_KEEP: z.coerce.number().int().min(1).max(365).default(14),
  })
  .refine(
    (c) =>
      [c.HIRZ_BACKUP_PASSPHRASE, c.HIRZ_BACKUP_PASSPHRASE_FILE, c.HIRZ_BACKUP_RECIPIENT].filter(Boolean)
        .length <= 1,
    {
      error: 'set only one of HIRZ_BACKUP_PASSPHRASE, HIRZ_BACKUP_PASSPHRASE_FILE and HIRZ_BACKUP_RECIPIENT',
      path: ['HIRZ_BACKUP_PASSPHRASE'],
    },
  )
  .refine((c) => !(c.HIRZ_SMTP_PASSWORD && c.HIRZ_SMTP_PASSWORD_FILE), {
    error: 'set only one of HIRZ_SMTP_PASSWORD and HIRZ_SMTP_PASSWORD_FILE',
    path: ['HIRZ_SMTP_PASSWORD'],
  })
  .refine((c) => !c.HIRZ_SMTP_HOST || c.HIRZ_SMTP_FROM, {
    error: 'HIRZ_SMTP_FROM is required when HIRZ_SMTP_HOST is set',
    path: ['HIRZ_SMTP_FROM'],
  })
  .refine((c) => !(c.HIRZ_OIDC_CLIENT_SECRET && c.HIRZ_OIDC_CLIENT_SECRET_FILE), {
    error: 'set only one of HIRZ_OIDC_CLIENT_SECRET and HIRZ_OIDC_CLIENT_SECRET_FILE',
    path: ['HIRZ_OIDC_CLIENT_SECRET'],
  })
  .refine(
    (c) =>
      !c.HIRZ_OIDC_ISSUER ||
      (c.HIRZ_OIDC_CLIENT_ID && (c.HIRZ_OIDC_CLIENT_SECRET || c.HIRZ_OIDC_CLIENT_SECRET_FILE)),
    {
      error:
        'HIRZ_OIDC_CLIENT_ID and HIRZ_OIDC_CLIENT_SECRET(_FILE) are required when HIRZ_OIDC_ISSUER is set',
      path: ['HIRZ_OIDC_ISSUER'],
    },
  )
  .refine((c) => !(c.HIRZ_MASTER_KEY && c.HIRZ_MASTER_KEY_FILE), {
    error: 'set only one of HIRZ_MASTER_KEY and HIRZ_MASTER_KEY_FILE',
    path: ['HIRZ_MASTER_KEY'],
  });

export type RawConfig = z.infer<typeof configSchema>;

export interface HirzConfig {
  publicUrl: string;
  origin: string;
  rpId: string;
  secureCookies: boolean;
  masterKey?: string;
  masterKeyFile?: string;
  dataDir: string;
  /** Provider plugin manifests (ADR 0044). */
  pluginDir: string;
  db: { dialect: 'sqlite'; path: string } | { dialect: 'pg'; url: string };
  host: string;
  port: number;
  trustProxy: boolean | string;
  logLevel: RawConfig['HIRZ_LOG_LEVEL'];
  demoMode: boolean;
  updateCheck: boolean;
  sessionIdleSeconds: number;
  sessionAbsoluteSeconds: number;
  webDir?: string;
  reportsUrl?: string;
  /** Read-only Docker socket proxy (ADR 0031); undefined = the services check is unavailable. */
  dockerProxyUrl?: string;
  setupToken?: string;
  /** OIDC sign-in (ADR 0038); undefined = off. */
  oidc?: {
    issuer: string;
    clientId: string;
    clientSecret?: string;
    clientSecretFile?: string;
    tokenAuth: 'client_secret_basic' | 'client_secret_post';
    name: string;
  };
  /** Encrypted backups (ADR 0017); undefined = backups off. */
  backup?: {
    dir: string;
    keep: number;
    passphrase?: string;
    passphraseFile?: string;
    recipient?: string;
    identityFile?: string;
  };
  /** Operator SMTP relay for email notifications (ADR 0016); undefined = email unavailable. */
  smtp?: {
    host: string;
    port: number;
    secure: 'starttls' | 'tls' | 'none';
    user?: string;
    password?: string;
    passwordFile?: string;
    from: string;
  };
}

export class ConfigError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid Hirz configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

function parseTrustProxy(v: string): boolean | string {
  if (v === 'true') return true;
  if (v === 'false' || v === '') return false;
  return v; // CIDR list / hop count passed to Fastify as-is
}

/** Validate environment at boot. Never includes secret values in error messages. */
export function loadConfig(env: Record<string, string | undefined>): HirzConfig {
  const relevant: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (k.startsWith('HIRZ_') && v !== undefined) relevant[k] = v;
  const parsed = configSchema.safeParse(relevant);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  const c = parsed.data;
  const url = new URL(c.HIRZ_PUBLIC_URL);
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new ConfigError([
      'HIRZ_PUBLIC_URL: must not contain a path (serve Hirz at the root of its origin)',
    ]);
  }
  const dbUrl = c.HIRZ_DB_URL ?? `sqlite:${c.HIRZ_DATA_DIR.replace(/\/+$/, '')}/hirz.sqlite`;
  const db: HirzConfig['db'] = dbUrl.startsWith('sqlite:')
    ? { dialect: 'sqlite', path: dbUrl.slice('sqlite:'.length) }
    : { dialect: 'pg', url: dbUrl };
  return {
    publicUrl: c.HIRZ_PUBLIC_URL,
    origin: url.origin,
    rpId: url.hostname,
    secureCookies: url.protocol === 'https:',
    masterKey: c.HIRZ_MASTER_KEY,
    masterKeyFile: c.HIRZ_MASTER_KEY_FILE,
    dataDir: c.HIRZ_DATA_DIR,
    pluginDir: c.HIRZ_PLUGIN_DIR ?? `${c.HIRZ_DATA_DIR.replace(/\/+$/, '')}/plugins`,
    db,
    host: c.HIRZ_HOST,
    port: c.HIRZ_PORT,
    trustProxy: parseTrustProxy(c.HIRZ_TRUST_PROXY),
    logLevel: c.HIRZ_LOG_LEVEL,
    demoMode: c.HIRZ_DEMO_MODE,
    updateCheck: c.HIRZ_UPDATE_CHECK,
    sessionIdleSeconds: c.HIRZ_SESSION_IDLE_SECONDS,
    sessionAbsoluteSeconds: c.HIRZ_SESSION_ABSOLUTE_SECONDS,
    webDir: c.HIRZ_WEB_DIR,
    reportsUrl: c.HIRZ_REPORTS_URL,
    dockerProxyUrl: c.HIRZ_DOCKER_PROXY_URL,
    setupToken: c.HIRZ_SETUP_TOKEN,
    oidc: c.HIRZ_OIDC_ISSUER
      ? {
          issuer: c.HIRZ_OIDC_ISSUER,
          clientId: c.HIRZ_OIDC_CLIENT_ID!,
          clientSecret: c.HIRZ_OIDC_CLIENT_SECRET,
          clientSecretFile: c.HIRZ_OIDC_CLIENT_SECRET_FILE,
          tokenAuth: c.HIRZ_OIDC_TOKEN_AUTH,
          name: c.HIRZ_OIDC_NAME,
        }
      : undefined,
    backup:
      c.HIRZ_BACKUP_PASSPHRASE || c.HIRZ_BACKUP_PASSPHRASE_FILE || c.HIRZ_BACKUP_RECIPIENT
        ? {
            dir: c.HIRZ_BACKUP_DIR ?? `${c.HIRZ_DATA_DIR.replace(/\/+$/, '')}/backups`,
            keep: c.HIRZ_BACKUP_KEEP,
            passphrase: c.HIRZ_BACKUP_PASSPHRASE,
            passphraseFile: c.HIRZ_BACKUP_PASSPHRASE_FILE,
            recipient: c.HIRZ_BACKUP_RECIPIENT,
            identityFile: c.HIRZ_BACKUP_IDENTITY_FILE,
          }
        : undefined,
    smtp: c.HIRZ_SMTP_HOST
      ? {
          host: c.HIRZ_SMTP_HOST,
          port: c.HIRZ_SMTP_PORT ?? (c.HIRZ_SMTP_SECURE === 'tls' ? 465 : 587),
          secure: c.HIRZ_SMTP_SECURE,
          user: c.HIRZ_SMTP_USER,
          password: c.HIRZ_SMTP_PASSWORD,
          passwordFile: c.HIRZ_SMTP_PASSWORD_FILE,
          from: c.HIRZ_SMTP_FROM!,
        }
      : undefined,
  };
}
