import { blob, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { DevicePosture, DomainChecks } from '@hirz/shared';

// Keep in lockstep with ./pg.ts (ADR 0001). Timestamps are epoch milliseconds.
const ts = (name: string) => integer(name, { mode: 'number' });
const bool = (name: string) => integer(name, { mode: 'boolean' });
const bytes = (name: string) => blob(name, { mode: 'buffer' });
const int = (name: string) => integer(name, { mode: 'number' });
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
  kind: text('kind', { enum: ['register', 'login', 'reauth', 'oidc'] }).notNull(),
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

/** Monitored identifiers (ADR 0011). The value is encrypted with the user's DEK; `value_bidx` dedups. */
export const identities = sqliteTable(
  'identities',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['email', 'phone', 'username'] }).notNull(),
    valueEnc: bytes('value_enc').notNull(),
    valueBidx: text('value_bidx').notNull(),
    label: text('label'),
    storage: text('storage', { enum: ['server', 'client_only'] }).notNull(),
    monitor: bool('monitor').notNull(),
    lastCheckedAt: ts('last_checked_at'),
    lastCheckProvider: text('last_check_provider'),
    lastCheckError: text('last_check_error'),
    /** Infostealer check (ADR 0023). */
    stealerCheckedAt: ts('stealer_checked_at'),
    stealerCheckProvider: text('stealer_check_provider'),
    stealerCheckError: text('stealer_check_error'),
    verifiedAt: ts('verified_at'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('identities_user_bidx_uq').on(t.userId, t.valueBidx)],
);

/** Breach catalog (public data; ADR 0011). */
export const breaches = sqliteTable(
  'breaches',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    providerKey: text('provider_key').notNull(),
    name: text('name').notNull(),
    title: text('title').notNull(),
    domain: text('domain'),
    breachDate: text('breach_date'),
    addedDate: ts('added_date'),
    modifiedDate: ts('modified_date'),
    pwnCount: int('pwn_count'),
    dataClasses: json<string[]>('data_classes').notNull(),
    flags: json<Record<string, boolean>>('flags').notNull(),
    description: text('description'),
    syncedAt: ts('synced_at').notNull(),
  },
  (t) => [
    uniqueIndex('breaches_provider_key_uq').on(t.provider, t.providerKey),
    index('breaches_name_idx').on(t.name),
    index('breaches_domain_idx').on(t.domain),
  ],
);

export const identityBreaches = sqliteTable(
  'identity_breaches',
  {
    id: text('id').primaryKey(),
    identityId: text('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' }),
    breachId: text('breach_id')
      .notNull()
      .references(() => breaches.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    firstSeen: ts('first_seen').notNull(),
    status: text('status', { enum: ['open', 'acknowledged', 'resolved'] }).notNull(),
    resolvedAt: ts('resolved_at'),
    history: json<{ status: string; at: number }[]>('history').notNull(),
  },
  (t) => [uniqueIndex('identity_breaches_uq').on(t.identityId, t.breachId)],
);

/** Infostealer hits per identity (ADR 0023). `details_enc` is under the user's DEK. Never auto-deleted. */
export const infostealerHits = sqliteTable(
  'infostealer_hits',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    identityId: text('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerKey: text('provider_key').notNull(),
    observedAt: ts('observed_at'),
    detailsEnc: bytes('details_enc').notNull(),
    status: text('status', { enum: ['open', 'acknowledged', 'resolved'] }).notNull(),
    history: json<{ status: string; at: number }[]>('history').notNull(),
    firstSeen: ts('first_seen').notNull(),
    lastSeen: ts('last_seen').notNull(),
    changedAt: ts('changed_at').notNull(),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [
    uniqueIndex('infostealer_hits_uq').on(t.identityId, t.provider, t.providerKey),
    index('infostealer_hits_user_idx').on(t.userId),
  ],
);

/** HIBP domain search results per verified domain (ADR 0023, admin only). `data_enc` is under the settings key. */
export const hibpDomainResults = sqliteTable('hibp_domain_results', {
  domain: text('domain').primaryKey(),
  checkedAt: ts('checked_at'),
  error: text('error'),
  aliases: int('aliases').notNull(),
  breachPairs: int('breach_pairs').notNull(),
  stealerPairs: int('stealer_pairs').notNull(),
  dataEnc: bytes('data_enc'),
  createdAt: ts('created_at').notNull(),
});

/** Home networks (ADR 0024). Owned by a household or a user; nothing is scanned before consent. */
export const networks = sqliteTable(
  'networks',
  {
    id: text('id').primaryKey(),
    ownerType: text('owner_type', { enum: ['user', 'household'] }).notNull(),
    ownerId: text('owner_id').notNull(),
    name: text('name').notNull(),
    cidrs: json<string[]>('cidrs').notNull(),
    consentAt: ts('consent_at'),
    consentBy: text('consent_by'),
    baselineAt: ts('baseline_at'),
    /** Latest router facts {router, dnsServers, at} under the settings key (ADR 0024 amendment 2.6b). */
    routerEnc: bytes('router_enc'),
    /** Agent-seen Wi-Fi {ssid, security, at} under the settings key (ADR 0024 amendment 2.6c). */
    wifiEnc: bytes('wifi_enc'),
    /** Manual Wi-Fi settings: wpa3|wpa2|wpa|wep|open|unknown, and yes|no|unknown. */
    wifiSecurity: text('wifi_security', { enum: ['wpa3', 'wpa2', 'wpa', 'wep', 'open', 'unknown'] })
      .notNull()
      .default('unknown'),
    wifiWps: text('wifi_wps', { enum: ['yes', 'no', 'unknown'] })
      .notNull()
      .default('unknown'),
    wifiGuest: text('wifi_guest', { enum: ['yes', 'no', 'unknown'] })
      .notNull()
      .default('unknown'),
    /** Public IPv4 the agent connected from {ip, at}, under the settings key (ADR 0024 amendment 2.6d). */
    publicEnc: bytes('public_enc'),
    /** Manual router settings: yes|no|unknown, and the last firmware update (ms) or null. */
    routerRemoteAdmin: text('router_remote_admin', { enum: ['yes', 'no', 'unknown'] })
      .notNull()
      .default('unknown'),
    routerAutoUpdate: text('router_auto_update', { enum: ['yes', 'no', 'unknown'] })
      .notNull()
      .default('unknown'),
    routerFirmwareAt: ts('router_firmware_at'),
    /** Outside check {consentIp, codeHash, codeExpiresAt, result} under the settings key (amendment 2.6e). */
    outsideEnc: bytes('outside_enc'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [index('networks_owner_idx').on(t.ownerType, t.ownerId)],
);

/** Hirz agents (ADR 0024). Enrolment code and token are stored as SHA-256 only. */
export const agents = sqliteTable(
  'agents',
  {
    id: text('id').primaryKey(),
    networkId: text('network_id')
      .notNull()
      .references(() => networks.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    enrollHash: text('enroll_hash').unique(),
    enrollExpiresAt: ts('enroll_expires_at'),
    tokenHash: text('token_hash').unique(),
    version: text('version'),
    platform: text('platform'),
    lastSeenAt: ts('last_seen_at'),
    lastReportAt: ts('last_report_at'),
    offlineNotifiedAt: ts('offline_notified_at'),
    createdBy: text('created_by').notNull(),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [index('agents_network_idx').on(t.networkId)],
);

/** Devices seen on a network (ADR 0024). MAC and hostname under the settings key. */
export const netDevices = sqliteTable(
  'net_devices',
  {
    id: text('id').primaryKey(),
    networkId: text('network_id')
      .notNull()
      .references(() => networks.id, { onDelete: 'cascade' }),
    keyBidx: text('key_bidx').notNull(),
    macEnc: bytes('mac_enc'),
    ip: text('ip').notNull(),
    hostnameEnc: bytes('hostname_enc'),
    vendor: text('vendor'),
    openPorts: json<number[]>('open_ports').notNull(),
    trusted: bool('trusted'),
    firstSeen: ts('first_seen').notNull(),
    lastSeen: ts('last_seen').notNull(),
  },
  (t) => [uniqueIndex('net_devices_key_uq').on(t.networkId, t.keyBidx)],
);

/** Owned domains and their latest checks (ADR 0025). The checks are public DNS facts. */
export const domains = sqliteTable(
  'domains',
  {
    id: text('id').primaryKey(),
    ownerType: text('owner_type', { enum: ['user', 'household'] }).notNull(),
    ownerId: text('owner_id').notNull(),
    name: text('name').notNull(),
    dkimSelectors: json<string[]>('dkim_selectors').notNull(),
    subdomains: json<string[]>('subdomains').notNull(),
    checksJson: json<DomainChecks>('checks_json'),
    lastCheckedAt: ts('last_checked_at'),
    /** Registration and certificate expiry (2.7b). */
    expiresAt: ts('expires_at'),
    certExpiresAt: ts('cert_expires_at'),
    /** Last lookalike scan; null = the next scan is the silent baseline (amendment 2.7c). */
    lookalikeCheckedAt: ts('lookalike_checked_at'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('domains_owner_name_uq').on(t.ownerType, t.ownerId, t.name)],
);

/**
 * Registered lookalikes of an owned domain (owner_type 'domain') or of a user's critical provider
 * (owner_type 'user', ADR 0025 amendment 2.7c). Candidates are public names; no user data.
 */
export const lookalikeHits = sqliteTable(
  'lookalike_hits',
  {
    id: text('id').primaryKey(),
    ownerType: text('owner_type', { enum: ['domain', 'user'] }).notNull(),
    ownerId: text('owner_id').notNull(),
    target: text('target').notNull(),
    candidate: text('candidate').notNull(),
    technique: text('technique').notNull(),
    hasA: bool('has_a').notNull(),
    hasMx: bool('has_mx').notNull(),
    active: bool('active').notNull(),
    firstSeen: ts('first_seen').notNull(),
    lastSeen: ts('last_seen').notNull(),
  },
  (t) => [uniqueIndex('lookalike_hits_uq').on(t.ownerType, t.ownerId, t.candidate)],
);

/** MAC vendor prefixes fetched at runtime from Wireshark's manuf (ADR 0024 amendment 2.6b). */
export const ouiPrefixes = sqliteTable('oui_prefixes', {
  prefix: text('prefix').primaryKey(),
  bits: int('bits').notNull(),
  vendor: text('vendor').notNull(),
});

/** Background jobs (ADR 0010). Payloads carry row ids only, never secrets or plaintext identifiers. */
export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    dedupeKey: text('dedupe_key').unique(),
    payload: json<Record<string, unknown>>('payload').notNull(),
    status: text('status', { enum: ['queued', 'running', 'done', 'dead'] }).notNull(),
    runAt: ts('run_at').notNull(),
    attempts: int('attempts').notNull(),
    maxAttempts: int('max_attempts').notNull(),
    lastError: text('last_error'),
    lockedAt: ts('locked_at'),
    lockedBy: text('locked_by'),
    createdAt: ts('created_at').notNull(),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('jobs_due_idx').on(t.status, t.runAt)],
);

/** Client Secret wrapped per unlock method (ADR 0012). The server can't unwrap these. */
export const clientSecretWraps = sqliteTable(
  'client_secret_wraps',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['prf', 'passphrase', 'device'] }).notNull(),
    credentialId: text('credential_id'),
    salt: text('salt'),
    wrapped: text('wrapped').notNull(),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('cs_wraps_user_cred_uq').on(t.userId, t.credentialId)],
);

export const vaultImports = sqliteTable(
  'vault_imports',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sourceType: text('source_type').notNull(),
    via: text('via', { enum: ['web', 'cli'] }).notNull(),
    importedAt: ts('imported_at').notNull(),
    entryCount: int('entry_count').notNull(),
    summaryJson: json<Record<string, unknown>>('summary_json').notNull(),
  },
  (t) => [index('vault_imports_user_idx').on(t.userId, t.importedAt)],
);

/** Derived facts only (PLAN §5.1). No plaintext ever reaches this table. */
export const vaultEntries = sqliteTable(
  'vault_entries',
  {
    id: text('id').primaryKey(),
    importId: text('import_id')
      .notNull()
      .references(() => vaultImports.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id'),
    domain: text('domain'),
    usernameBidx: text('username_bidx'),
    strength: int('strength'),
    crackBucket: text('crack_bucket'),
    lengthBucket: text('length_bucket'),
    pwnedCount: int('pwned_count'),
    reuseGroup: text('reuse_group'),
    householdReuseTag: text('household_reuse_tag'),
    urlInsecure: bool('url_insecure').notNull(),
    hasTotp: bool('has_totp').notNull(),
    hasPasskey: bool('has_passkey').notNull(),
    pwModifiedAt: ts('pw_modified_at'),
  },
  (t) => [
    index('vault_entries_import_idx').on(t.importId),
    index('vault_entries_user_reuse_idx').on(t.userId, t.reuseGroup),
  ],
);

/** Account inventory (PLAN §2.3, ADR 0013). `notes_enc` holds {notes, codesLocation} under the user's DEK. */
export const accounts = sqliteTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    householdId: text('household_id'),
    domain: text('domain').notNull(),
    label: text('label').notNull(),
    identityId: text('identity_id').references(() => identities.id, { onDelete: 'set null' }),
    usernameBidx: text('username_bidx'),
    tier: text('tier', { enum: ['critical', 'high', 'normal'] }).notNull(),
    tierSource: text('tier_source', { enum: ['auto', 'user'] }).notNull(),
    twofaMethods: json<string[]>('twofa_methods').notNull(),
    twofaPhoneId: text('twofa_phone_id').references(() => identities.id, { onDelete: 'set null' }),
    smsFallback: bool('sms_fallback').notNull(),
    recovery: json<{
      emailIdentityId: string | null;
      phoneIdentityId: string | null;
      codesStored: boolean;
      verified: boolean;
    }>('recovery').notNull(),
    status: text('status', { enum: ['active', 'dormant', 'deleted'] }).notNull(),
    lastReviewedAt: ts('last_reviewed_at'),
    notesEnc: bytes('notes_enc'),
    source: text('source', { enum: ['import', 'manual'] }).notNull(),
    edited: bool('edited').notNull(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('accounts_user_idx').on(t.userId),
    uniqueIndex('accounts_user_domain_bidx_uq').on(t.userId, t.domain, t.usernameBidx),
  ],
);

/** Security keys and passkey providers (PLAN §2.3, ADR 0022). `location_enc` is under the user's DEK. */
export const securityKeys = sqliteTable(
  'security_keys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['hardware', 'passkey_provider'] }).notNull(),
    label: text('label').notNull(),
    model: text('model'),
    locationEnc: bytes('location_enc'),
    addedAt: ts('added_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('security_keys_user_idx').on(t.userId)],
);

/** Which accounts each key is enrolled on (ADR 0022). */
export const keyEnrollments = sqliteTable(
  'key_enrollments',
  {
    keyId: text('key_id')
      .notNull()
      .references(() => securityKeys.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.keyId, t.accountId] }),
    index('key_enrollments_account_idx').on(t.accountId),
    index('key_enrollments_user_idx').on(t.userId),
  ],
);

/** Recovery fire drills (PLAN §2.3, ADR 0022). At most one pending drill (completed_at null) per account. */
export const recoveryDrills = sqliteTable(
  'recovery_drills',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    dueAt: ts('due_at').notNull(),
    completedAt: ts('completed_at'),
    result: json<{ items: Record<string, 'ok' | 'failed' | 'skipped'> }>('result'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [
    index('recovery_drills_user_idx').on(t.userId),
    index('recovery_drills_account_idx').on(t.accountId, t.completedAt),
  ],
);

/** Public site datasets (2FA Directory, Passkeys Directory; ADR 0013). Replaced on each sync. */
export const siteDatasets = sqliteTable(
  'site_datasets',
  {
    id: text('id').primaryKey(),
    dataset: text('dataset', { enum: ['twofa', 'passkeys', 'deletion'] }).notNull(),
    domain: text('domain').notNull(),
    data: json<Record<string, unknown>>('data').notNull(),
    syncedAt: ts('synced_at').notNull(),
  },
  (t) => [uniqueIndex('site_datasets_uq').on(t.dataset, t.domain)],
);

/** Findings (PLAN §9, ADR 0014). Severity in thousandths; one row per (owner, kind, subject). */
export const findings = sqliteTable(
  'findings',
  {
    id: text('id').primaryKey(),
    ownerType: text('owner_type', { enum: ['user', 'household'] }).notNull(),
    ownerId: text('owner_id').notNull(),
    pillar: text('pillar').notNull(),
    kind: text('kind').notNull(),
    severity: int('severity').notNull(),
    tier: text('tier', { enum: ['critical', 'high', 'normal'] }).notNull(),
    subjectType: text('subject_type').notNull(),
    subjectId: text('subject_id').notNull(),
    detailsJson: json<Record<string, string | number | boolean | null>>('details_json').notNull(),
    status: text('status', { enum: ['open', 'snoozed', 'resolved', 'ignored'] }).notNull(),
    resolvedBy: text('resolved_by', { enum: ['auto', 'user'] }),
    factsAt: ts('facts_at').notNull(),
    firstSeen: ts('first_seen').notNull(),
    lastSeen: ts('last_seen').notNull(),
    resolvedAt: ts('resolved_at'),
    snoozedUntil: ts('snoozed_until'),
  },
  (t) => [
    uniqueIndex('findings_subject_uq').on(t.ownerType, t.ownerId, t.kind, t.subjectType, t.subjectId),
    index('findings_owner_status_idx').on(t.ownerType, t.ownerId, t.status),
  ],
);

/** Weekly tasks (ADR 0014). `risk_reduction` in hundredths of a score point. */
export const tasks = sqliteTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    findingId: text('finding_id')
      .notNull()
      .references(() => findings.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    effortMinutes: int('effort_minutes').notNull(),
    riskReduction: int('risk_reduction').notNull(),
    weekStart: text('week_start').notNull(),
    rolledOver: bool('rolled_over').notNull(),
    status: text('status', { enum: ['open', 'done', 'skipped'] }).notNull(),
    completedAt: ts('completed_at'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [index('tasks_user_week_idx').on(t.userId, t.weekStart)],
);

/** Daily score per owner (ADR 0014). `total` in hundredths (null = no data); coverage in percent. */
export const scoreSnapshots = sqliteTable(
  'score_snapshots',
  {
    id: text('id').primaryKey(),
    ownerType: text('owner_type', { enum: ['user', 'household'] }).notNull(),
    ownerId: text('owner_id').notNull(),
    date: text('date').notNull(),
    total: int('total'),
    coverage: int('coverage').notNull(),
    pillarsJson: json<Record<string, number | null>>('pillars_json').notNull(),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('score_snapshots_uq').on(t.ownerType, t.ownerId, t.date)],
);

/** Checklist answers (ADR 0015). Items live in data/checklist/checklist.yaml. */
export const checklistProgress = sqliteTable(
  'checklist_progress',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    itemKey: text('item_key').notNull(),
    state: text('state', { enum: ['todo', 'done', 'na'] }).notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [uniqueIndex('checklist_progress_uq').on(t.userId, t.itemKey)],
);

/** Notification channels (ADR 0016). All settings, incl. tokens, encrypted under the user's DEK. */
export const notificationChannels = sqliteTable(
  'notification_channels',
  {
    id: text('id').primaryKey(),
    ownerType: text('owner_type', { enum: ['user', 'household'] }).notNull(),
    ownerId: text('owner_id').notNull(),
    type: text('type', {
      enum: ['ntfy', 'webhook', 'telegram', 'email', 'gotify', 'discord', 'slack', 'matrix', 'webpush'],
    }).notNull(),
    name: text('name').notNull(),
    configEnc: bytes('config_enc').notNull(),
    minSeverity: text('min_severity', { enum: ['info', 'warning', 'critical'] }).notNull(),
    detail: text('detail', { enum: ['minimal', 'full'] }).notNull(),
    quietHours: json<{ start: string; end: string; allowCritical: boolean }>('quiet_hours'),
    /** Route groups (ADR 0016 amendment); null = the defaults (every alert group, no digest). */
    routes: json<string[]>('routes'),
    enabled: bool('enabled').notNull(),
    lastSentAt: ts('last_sent_at'),
    lastError: text('last_error'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [index('notification_channels_owner_idx').on(t.ownerType, t.ownerId)],
);

/** Delivery attempts (ADR 0016). Never the message text. */
export const notificationsLog = sqliteTable(
  'notifications_log',
  {
    id: text('id').primaryKey(),
    channelId: text('channel_id')
      .notNull()
      .references(() => notificationChannels.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    severity: text('severity').notNull(),
    status: text('status', { enum: ['sent', 'failed'] }).notNull(),
    error: text('error'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [index('notifications_log_channel_idx').on(t.channelId, t.createdAt)],
);

/** Encrypted backup runs (ADR 0017). */
export const backups = sqliteTable('backups', {
  id: text('id').primaryKey(),
  startedAt: ts('started_at').notNull(),
  finishedAt: ts('finished_at'),
  target: text('target').notNull(),
  size: int('size'),
  status: text('status', { enum: ['running', 'ok', 'failed'] }).notNull(),
  checksum: text('checksum'),
  error: text('error'),
  restoreTestedAt: ts('restore_tested_at'),
  restoreResult: text('restore_result'),
});

/** Households (ADR 0019). One per user in v1. */
export const households = sqliteTable('households', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  hrkRotationRecommended: bool('hrk_rotation_recommended').notNull(),
  /** MSP overview sharing (ADR 0046): when a household admin turned it on, and who. */
  mspSharedAt: ts('msp_shared_at'),
  mspSharedBy: text('msp_shared_by'),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull(),
});

/** Membership + role. `boxPublicKey`/`hrkWrapped` are client-made (X25519 public key, sealed HRK). */
export const householdMembers = sqliteTable(
  'household_members',
  {
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['admin', 'member', 'dependent'] }).notNull(),
    shareDetails: bool('share_details').notNull(),
    boxPublicKey: text('box_public_key'),
    hrkWrapped: text('hrk_wrapped'),
    joinedAt: ts('joined_at').notNull(),
  },
  (t) => [index('household_members_household_idx').on(t.householdId)],
);

/** Invites (ADR 0019): only SHA-256(token) is stored; email encrypted under the inviter's DEK. */
export const invites = sqliteTable(
  'invites',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    role: text('role', { enum: ['admin', 'member', 'dependent'] }).notNull(),
    nameHint: text('name_hint'),
    emailEnc: bytes('email_enc'),
    createdBy: text('created_by').notNull(),
    expiresAt: ts('expires_at').notNull(),
    acceptedAt: ts('accepted_at'),
    acceptedBy: text('accepted_by'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [index('invites_household_idx').on(t.householdId)],
);

/** CLI devices (ADR 0020): one-time enrolment token, then a device token. Only SHA-256 hashes stored. */
export const cliDevices = sqliteTable(
  'cli_devices',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    enrollHash: text('enroll_hash').unique(),
    enrollExpiresAt: ts('enroll_expires_at'),
    tokenHash: text('token_hash').unique(),
    createdAt: ts('created_at').notNull(),
    enrolledAt: ts('enrolled_at'),
    lastSeenAt: ts('last_seen_at'),
  },
  (t) => [index('cli_devices_user_idx').on(t.userId)],
);

/**
 * The user's own phones, tablets and computers (PLAN §2.8, ADR 0030): guided-check answers, later agent
 * check-ins. Names are the user's labels; nothing here identifies the hardware.
 */
export const endpoints = sqliteTable(
  'endpoints',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    agentId: text('agent_id'),
    source: text('source', { enum: ['manual', 'agent'] }).notNull(),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['phone', 'tablet', 'laptop', 'desktop'] }).notNull(),
    os: text('os', { enum: ['ios', 'android', 'windows', 'macos', 'linux', 'chromeos', 'other'] }).notNull(),
    osVersion: text('os_version'),
    posture: json<DevicePosture>('posture').notNull(),
    reviewedAt: ts('reviewed_at'),
    lastSeen: ts('last_seen'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
    /** Agent check-in (amendment 30b): one-time code, then a token; SHA-256 hashes only. */
    enrollHash: text('enroll_hash').unique(),
    enrollExpiresAt: ts('enroll_expires_at'),
    tokenHash: text('token_hash').unique(),
    agentVersion: text('agent_version'),
    /** Checks the last check-in answered (the rest stay the user's answers). */
    agentChecks: json<string[]>('agent_checks'),
    pendingUpdates: int('pending_updates'),
  },
  (t) => [index('endpoints_user_idx').on(t.userId)],
);

/** Connected-apps reviews per sign-in platform (PLAN §2.9, ADR 0032). Counts only, no app names. */
export const appReviews = sqliteTable(
  'app_reviews',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: text('platform', { enum: ['google', 'microsoft', 'github', 'meta', 'apple', 'x'] }).notNull(),
    reviewedAt: ts('reviewed_at').notNull(),
    removed: int('removed'),
    kept: int('kept'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.platform] })],
);

/** Data broker registries fetched at runtime (ADR 0033). Public business records, shared by everyone. */
export const brokers = sqliteTable('brokers', {
  key: text('key').primaryKey(),
  source: text('source', { enum: ['ca_registry'] }).notNull(),
  name: text('name').notNull(),
  dba: text('dba'),
  website: text('website'),
  email: text('email'),
  rightsUrl: text('rights_url'),
  country: text('country'),
  syncedAt: ts('synced_at').notNull(),
});

/** A user's deletion requests to brokers (ADR 0033). Company, law, status and dates; no letter text. */
export const brokerRequests = sqliteTable(
  'broker_requests',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    brokerKey: text('broker_key'),
    brokerName: text('broker_name').notNull(),
    website: text('website'),
    law: text('law', { enum: ['gdpr', 'uk_gdpr', 'ccpa', 'other'] }).notNull(),
    status: text('status', { enum: ['sent', 'confirmed', 'refused', 'cancelled'] }).notNull(),
    sentAt: ts('sent_at').notNull(),
    followUpAt: ts('follow_up_at').notNull(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('broker_requests_user_idx').on(t.userId)],
);

/** Last username-exposure run per handle identity (ADR 0034). */
export const handleChecks = sqliteTable('handle_checks', {
  identityId: text('identity_id')
    .primaryKey()
    .references(() => identities.id, { onDelete: 'cascade' }),
  checkedAt: ts('checked_at').notNull(),
  unknown: int('unknown').notNull(),
});

/** Sites where the user's own handle has a profile (ADR 0034). Site keys only, never the handle. */
export const handleHits = sqliteTable(
  'handle_hits',
  {
    identityId: text('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' }),
    site: text('site').notNull(),
    status: text('status', { enum: ['found', 'dismissed', 'added'] }).notNull(),
    firstSeen: ts('first_seen').notNull(),
    lastSeen: ts('last_seen').notNull(),
  },
  (t) => [primaryKey({ columns: [t.identityId, t.site] })],
);

/** Program enrolments (ADR 0035): when it started and finished, and the manual steps ticked. */
export const programEnrollments = sqliteTable(
  'program_enrollments',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    programKey: text('program_key').notNull(),
    startedAt: ts('started_at').notNull(),
    completedAt: ts('completed_at'),
    manualDone: json<string[]>('manual_done').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.programKey] })],
);

/** Badges a user earned (PLAN §9, ADR 0036). */
export const achievements = sqliteTable(
  'achievements',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    earnedAt: ts('earned_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

/** An OIDC subject linked to a Hirz user (ADR 0038). Linked only by the signed-in user, never by email. */
export const oidcIdentities = sqliteTable(
  'oidc_identities',
  {
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [
    primaryKey({ columns: [t.issuer, t.subject] }),
    uniqueIndex('oidc_identities_user_issuer_idx').on(t.userId, t.issuer),
  ],
);

/** Dead man's switch settings (PLAN §9, ADR 0039). `warnings` = the current cycle and stages sent. */
export const legacySettings = sqliteTable('legacy_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  enabled: bool('enabled').notNull(),
  inactivityDays: int('inactivity_days').notNull(),
  noteEnc: bytes('note_enc'),
  warnings: json<{ cycle: number; sent: { stage: number; at: number }[] } | null>('warnings'),
  releasedAt: ts('released_at'),
  updatedAt: ts('updated_at').notNull(),
});

/** Trusted contacts who receive the emergency kit on release (ADR 0039). Code stored hashed. */
export const legacyContacts = sqliteTable(
  'legacy_contacts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    emailEnc: bytes('email_enc').notNull(),
    locale: text('locale').notNull(),
    verifiedAt: ts('verified_at'),
    codeHash: text('code_hash'),
    codeExpiresAt: ts('code_expires_at'),
    codeAttempts: int('code_attempts').notNull(),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [index('legacy_contacts_user_idx').on(t.userId)],
);

/** Household assist sessions (ADR 0041): a member lets an admin help with tasks and the checklist. */
export const assistSessions = sqliteTable(
  'assist_sessions',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    adminId: text('admin_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    memberId: text('member_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').$type<'requested' | 'active' | 'ended'>().notNull(),
    createdAt: ts('created_at').notNull(),
    acceptedAt: ts('accepted_at'),
    expiresAt: ts('expires_at').notNull(),
    endedAt: ts('ended_at'),
  },
  (t) => [
    index('assist_sessions_member_idx').on(t.memberId),
    index('assist_sessions_admin_idx').on(t.adminId),
  ],
);
