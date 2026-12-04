import { z } from 'zod';
import { emailSchema } from './breaches.ts';

/** Notification channels API (PLAN §2.11, ADR 0016). */

export const CHANNEL_TYPES = [
  'ntfy',
  'webhook',
  'telegram',
  'email',
  'gotify',
  'discord',
  'slack',
  'matrix',
  'webpush',
] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];
export const SEVERITIES = ['info', 'warning', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const DETAIL_LEVELS = ['minimal', 'full'] as const;
export const NOTIFY_EVENTS = [
  'service_breached',
  'identity_breach',
  'infostealer_hit',
  'domain_breach',
  'new_device',
  'agent_offline',
  'domain_expiry',
  'cert_expiry',
  'lookalike_found',
  'digest',
  'legacy_warning',
  'legacy_released',
  'test',
] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

/** Per-channel routing (ADR 0016 amendment): which groups of events a channel receives. */
export const ROUTE_GROUPS = ['breaches', 'network', 'domains', 'digest'] as const;
export type RouteGroup = (typeof ROUTE_GROUPS)[number];
/** `null` = always delivered (tests). */
export const EVENT_GROUP: Record<NotifyEvent, RouteGroup | null> = {
  service_breached: 'breaches',
  identity_breach: 'breaches',
  infostealer_hit: 'breaches',
  domain_breach: 'breaches',
  new_device: 'network',
  agent_offline: 'network',
  domain_expiry: 'domains',
  cert_expiry: 'domains',
  lookalike_found: 'domains',
  digest: 'digest',
  // Legacy messages reach every enabled channel, whatever its routing (ADR 0039).
  legacy_warning: null,
  legacy_released: null,
  test: null,
};
/** Routing of channels that never chose: every alert group, no digest (it's opt-in). */
export const DEFAULT_ROUTES: readonly RouteGroup[] = ['breaches', 'network', 'domains'];

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM');
/** Quiet hours in the user's time zone; the window may cross midnight. */
export const quietHoursSchema = z
  .object({
    start: hhmm,
    end: hhmm,
    /** Critical alerts still go out during quiet hours. */
    allowCritical: z.boolean(),
  })
  .strict()
  .refine((q) => q.start !== q.end, 'empty window');
export type QuietHours = z.infer<typeof quietHoursSchema>;
const routesSchema = z
  .array(z.enum(ROUTE_GROUPS))
  .max(ROUTE_GROUPS.length)
  .transform((r) => [...new Set(r)]);

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'http(s) only');
const secret = z
  .string()
  .trim()
  .min(8)
  .max(256)
  .regex(/^[\x21-\x7e]+$/);

/** Channel settings per type. Secrets (token, secret) are write-only. */
export const channelConfigSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('ntfy'),
      server: httpUrl.default('https://ntfy.sh'),
      topic: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
      token: secret.optional(),
    })
    .strict(),
  z.object({ type: z.literal('webhook'), url: httpUrl, secret: secret.optional() }).strict(),
  z
    .object({
      type: z.literal('telegram'),
      token: z.string().regex(/^\d{5,15}:[A-Za-z0-9_-]{30,60}$/),
      chatId: z.string().regex(/^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/),
    })
    .strict(),
  z.object({ type: z.literal('email'), to: emailSchema }).strict(),
  // Phase 2 channels (ADR 0016 amendment). Webhook URLs of Discord/Slack are secrets themselves.
  z.object({ type: z.literal('gotify'), server: httpUrl, token: secret }).strict(),
  z
    .object({
      type: z.literal('discord'),
      url: z
        .string()
        .trim()
        .regex(/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,100}$/),
    })
    .strict(),
  z
    .object({
      type: z.literal('slack'),
      url: z
        .string()
        .trim()
        .regex(/^https:\/\/hooks\.slack\.com\/services\/[A-Z0-9]{5,20}\/[A-Z0-9]{5,20}\/[A-Za-z0-9]{10,40}$/),
    })
    .strict(),
  z
    .object({
      type: z.literal('matrix'),
      server: httpUrl,
      roomId: z.string().regex(/^![A-Za-z0-9._=-]{1,80}:[A-Za-z0-9.-]{1,200}(:\d{1,5})?$/),
      token: secret,
    })
    .strict(),
  // Web Push to an installed Hirz app (ADR 0048): the browser's subscription; payloads are end-to-end
  // encrypted (RFC 8291), so the push service only relays ciphertext.
  z
    .object({
      type: z.literal('webpush'),
      endpoint: z
        .string()
        .trim()
        .max(1000)
        .url()
        .refine((u) => u.startsWith('https://'), 'https only'),
      keys: z
        .object({
          /** Uncompressed P-256 public key, base64url (65 bytes). */
          p256dh: z.string().regex(/^[A-Za-z0-9_-]{86,88}={0,2}$/),
          /** Auth secret, base64url (16 bytes). */
          auth: z.string().regex(/^[A-Za-z0-9_-]{22,24}={0,2}$/),
        })
        .strict(),
      /** A label for the device, e.g. "Firefox on Android". */
      device: z.string().trim().max(80).optional(),
    })
    .strict(),
]);
export type ChannelConfig = z.infer<typeof channelConfigSchema>;

/** The server's VAPID public key (base64url, uncompressed P-256) for `pushManager.subscribe`. */
export const webPushKeySchema = z.object({ publicKey: z.string() });
/** Push service hosts Hirz may deliver to (egress allowlist of the `webpush` provider). */
export const WEB_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
] as const;

export const channelCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    minSeverity: z.enum(SEVERITIES).default('warning'),
    detail: z.enum(DETAIL_LEVELS).default('minimal'),
    config: channelConfigSchema,
    quietHours: quietHoursSchema.nullable().optional(),
    routes: routesSchema.optional(),
  })
  .strict();

export const channelUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    minSeverity: z.enum(SEVERITIES).optional(),
    detail: z.enum(DETAIL_LEVELS).optional(),
    enabled: z.boolean().optional(),
    quietHours: quietHoursSchema.nullable().optional(),
    routes: routesSchema.optional(),
  })
  .strict();

export const channelSchema = z.object({
  id: z.string(),
  type: z.enum(CHANNEL_TYPES),
  name: z.string(),
  enabled: z.boolean(),
  minSeverity: z.enum(SEVERITIES),
  detail: z.enum(DETAIL_LEVELS),
  /** Non-secret settings shown to the owner. */
  target: z.string(),
  hasSecret: z.boolean(),
  quietHours: quietHoursSchema.nullable(),
  routes: z.array(z.enum(ROUTE_GROUPS)),
  lastSentAt: z.number().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.number(),
});
export type Channel = z.infer<typeof channelSchema>;

export const channelListSchema = z.object({
  channels: z.array(channelSchema),
  /** Types an admin has enabled (and, for email, SMTP is configured). */
  available: z.array(z.enum(CHANNEL_TYPES)),
});
export type ChannelList = z.infer<typeof channelListSchema>;

export const testResultSchema = z.object({ ok: z.boolean(), error: z.string().nullable() });
