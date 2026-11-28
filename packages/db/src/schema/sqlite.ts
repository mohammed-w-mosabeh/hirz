import { blob, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Keep in lockstep with ./pg.ts (ADR 0001). Timestamps are epoch milliseconds.
const ts = (name: string) => integer(name, { mode: 'number' });
const bool = (name: string) => integer(name, { mode: 'boolean' });
const bytes = (name: string) => blob(name, { mode: 'buffer' });
const json = <T>(name: string) => text(name, { mode: 'json' }).$type<T>();

export const appMeta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: ts('updated_at').notNull(),
});

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  handle: text('handle').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role', { enum: ['admin', 'user'] }).notNull(),
  locale: text('locale').notNull(),
  timezone: text('timezone').notNull(),
  theme: text('theme').notNull(),
  numerals: text('numerals').notNull(),
  threatProfile: text('threat_profile').notNull(),
  dekWrapped: bytes('dek_wrapped').notNull(),
  csSalt: bytes('cs_salt'),
  csMode: text('cs_mode', { enum: ['prf', 'passphrase', 'none'] }).notNull(),
  settingsJson: json<Record<string, unknown>>('settings_json').notNull(),
  createdAt: ts('created_at').notNull(),
  lastActiveAt: ts('last_active_at'),
});

export const webauthnCredentials = sqliteTable(
  'webauthn_credentials',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull().unique(),
    publicKey: bytes('public_key').notNull(),
    counter: integer('counter', { mode: 'number' }).notNull(),
    transports: json<string[]>('transports').notNull(),
    prfSupported: bool('prf_supported').notNull(),
    name: text('name').notNull(),
    createdAt: ts('created_at').notNull(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [index('webauthn_credentials_user_idx').on(t.userId)],
);

export const passwordCredentials = sqliteTable('password_credentials', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  hashArgon2id: text('hash_argon2id'),
  totpSecretEnc: bytes('totp_secret_enc'),
  totpPendingEnc: bytes('totp_pending_enc'),
  totpEnabledAt: ts('totp_enabled_at'),
  totpLastStep: integer('totp_last_step', { mode: 'number' }),
  recoveryCodesHash: json<string[]>('recovery_codes_hash'),
  updatedAt: ts('updated_at').notNull(),
});

export const sessions = sqliteTable(
  'sessions',
  {
    idHash: text('id_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    createdAt: ts('created_at').notNull(),
    lastSeenAt: ts('last_seen_at').notNull(),
    expiresAt: ts('expires_at').notNull(),
    reauthAt: ts('reauth_at'),
    ipHash: text('ip_hash'),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const authChallenges = sqliteTable('auth_challenges', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['register', 'login', 'reauth'] }).notNull(),
  challenge: text('challenge').notNull(),
  userId: text('user_id'),
  expiresAt: ts('expires_at').notNull(),
});

export const apiTokens = sqliteTable('api_tokens', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  scopes: json<string[]>('scopes').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  lastUsedAt: ts('last_used_at'),
  expiresAt: ts('expires_at'),
  createdAt: ts('created_at').notNull(),
});

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id', { mode: 'number' }).primaryKey({ autoIncrement: true }),
    at: ts('at').notNull(),
    actor: text('actor'),
    action: text('action').notNull(),
    target: text('target'),
    ipHash: text('ip_hash'),
    meta: json<Record<string, unknown>>('meta'),
    prevHash: text('prev_hash').notNull(),
    hash: text('hash').notNull(),
  },
  (t) => [index('audit_log_at_idx').on(t.at)],
);

/** Instance-wide external provider settings (ADR 0009). Absent row = disabled. */
export const providerSettings = sqliteTable('provider_settings', {
  provider: text('provider').primaryKey(),
  enabled: bool('enabled').notNull(),
  apiKeyEnc: bytes('api_key_enc'),
  rateLimit: json<Record<string, unknown>>('rate_limit'),
  lastUsedAt: ts('last_used_at'),
  lastError: text('last_error'),
  updatedAt: ts('updated_at').notNull(),
  updatedBy: text('updated_by'),
});
