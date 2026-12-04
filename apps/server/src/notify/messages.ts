import { resources } from '@hirz/i18n';
import type { ChannelConfig, Locale, NotifyEvent, Severity } from '@hirz/shared';

/** Notification text and per-channel requests (ADR 0016). Pure. */

export interface EventData {
  /** Account site (full detail only). */
  site?: string;
  /** Public breach names (full detail only). */
  breaches?: string[];
  /** Weekly digest numbers (any detail level). */
  digest?: { score: number | null; delta: number | null; open: number; fresh: number };
  /** Days until the legacy release (ADR 0039). */
  days?: number;
}

export interface Message {
  event: NotifyEvent;
  severity: Severity;
  title: string;
  message: string;
  url: string;
}

export const EVENT_SEVERITY: Record<NotifyEvent, Severity> = {
  service_breached: 'critical',
  identity_breach: 'warning',
  infostealer_hit: 'critical',
  domain_breach: 'warning',
  new_device: 'warning',
  agent_offline: 'warning',
  domain_expiry: 'critical',
  cert_expiry: 'warning',
  lookalike_found: 'warning',
  digest: 'info',
  legacy_warning: 'critical',
  legacy_released: 'critical',
  test: 'info',
};
export const EVENT_PATH: Record<NotifyEvent, string> = {
  service_breached: '/findings',
  identity_breach: '/identities',
  infostealer_hit: '/identities',
  domain_breach: '/admin/hibp-domains',
  new_device: '/network',
  agent_offline: '/network',
  domain_expiry: '/domains',
  cert_expiry: '/domains',
  lookalike_found: '/domains',
  digest: '/',
  legacy_warning: '/legacy',
  legacy_released: '/legacy',
  test: '/settings/notifications',
};
const RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

/** Seconds since local midnight in `timeZone` (falls back to UTC for an unknown zone). */
export function localSeconds(now: number, timeZone: string): number {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
  } catch {
    return Math.floor((now % 86_400_000) / 1000);
  }
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return n('hour') * 3600 + n('minute') * 60 + n('second');
}

/**
 * How long to hold a message for quiet hours (ADR 0016 amendment): 0 outside the window, else the time
 * until it ends. The window may cross midnight ("22:00"–"07:00").
 */
export function quietDelayMs(
  q: { start: string; end: string } | null,
  timeZone: string,
  now: number,
): number {
  if (!q) return 0;
  const secs = (hm: string) => Number(hm.slice(0, 2)) * 3600 + Number(hm.slice(3, 5)) * 60;
  const s = secs(q.start);
  const e = secs(q.end);
  const cur = localSeconds(now, timeZone);
  const inside = s < e ? cur >= s && cur < e : cur >= s || cur < e;
  if (!inside) return 0;
  return ((((e - cur) % 86_400) + 86_400) % 86_400) * 1000;
}
export const meetsSeverity = (event: Severity, min: Severity) => RANK[event] >= RANK[min];

type NotifyCatalog = Record<NotifyEvent, { title: string; titleFull: string; body: string }>;
const fill = (s: string, vars: Record<string, string>) =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');

/** Strip control characters and cap length: names come from external catalogs. */
const clean = (s: string, max = 120) =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .trim()
    .slice(0, max);

export function composeMessage(opts: {
  event: NotifyEvent;
  detail: 'minimal' | 'full';
  locale: Locale;
  publicUrl: string;
  data?: EventData;
}): Message {
  const cat = (resources[opts.locale] ?? resources.en).translation.notify as unknown as NotifyCatalog;
  const t = cat[opts.event];
  const full = opts.detail === 'full' && (opts.data?.site || opts.data?.breaches?.length);
  const g = opts.data?.digest;
  const vars = {
    site: clean(opts.data?.site ?? ''),
    breaches: clean((opts.data?.breaches ?? []).slice(0, 5).join(', '), 300),
    score: g?.score === null || g?.score === undefined ? '–' : String(g.score),
    delta: g?.delta === null || g?.delta === undefined ? '±0' : g.delta > 0 ? `+${g.delta}` : String(g.delta),
    open: String(g?.open ?? 0),
    fresh: String(g?.fresh ?? 0),
    days: String(opts.data?.days ?? ''),
  };
  return {
    event: opts.event,
    severity: EVENT_SEVERITY[opts.event],
    title: full ? fill(t.titleFull, vars) : fill(t.title, vars),
    message: fill(t.body, vars),
    url: new URL(EVENT_PATH[opts.event], opts.publicUrl).toString(),
  };
}

export interface HttpRequest {
  provider: 'ntfy' | 'webhook' | 'telegram' | 'gotify' | 'discord' | 'slack' | 'matrix' | 'webpush';
  method?: 'POST' | 'PUT';
  url: string;
  headers: Record<string, string>;
  body: string | Buffer;
}

const NTFY_PRIORITY: Record<Severity, number> = { info: 2, warning: 3, critical: 5 };
const GOTIFY_PRIORITY: Record<Severity, number> = { info: 2, warning: 5, critical: 8 };
const plain = (msg: Message) => `${msg.title}\n\n${msg.message}\n${msg.url}`;

/** Build the outbound request for an HTTP channel; signing is done by the caller (needs crypto). */
export function buildRequest(
  config: Exclude<ChannelConfig, { type: 'email' | 'webpush' }>,
  msg: Message,
  now: number,
): HttpRequest & { body: string } {
  switch (config.type) {
    case 'ntfy':
      // JSON publishing to the server root keeps non-ASCII titles intact.
      return {
        provider: 'ntfy',
        url: new URL('/', config.server).toString(),
        headers: {
          'content-type': 'application/json',
          ...(config.token ? { authorization: `Bearer ${config.token}` } : {}),
        },
        body: JSON.stringify({
          topic: config.topic,
          title: msg.title,
          message: msg.message,
          priority: NTFY_PRIORITY[msg.severity],
          tags: msg.severity === 'critical' ? ['warning'] : ['shield'],
          click: msg.url,
        }),
      };
    case 'webhook':
      return {
        provider: 'webhook',
        url: config.url,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          event: msg.event,
          severity: msg.severity,
          title: msg.title,
          message: msg.message,
          url: msg.url,
          sentAt: new Date(now).toISOString(),
        }),
      };
    case 'gotify':
      return {
        provider: 'gotify',
        url: new URL('message', config.server.endsWith('/') ? config.server : `${config.server}/`).toString(),
        headers: { 'content-type': 'application/json', 'x-gotify-key': config.token },
        body: JSON.stringify({
          title: msg.title,
          message: msg.message,
          priority: GOTIFY_PRIORITY[msg.severity],
          extras: { 'client::notification': { click: { url: msg.url } } },
        }),
      };
    case 'discord':
      return {
        provider: 'discord',
        url: config.url,
        headers: { 'content-type': 'application/json' },
        // No pings, whatever the text contains.
        body: JSON.stringify({ content: plain(msg), allowed_mentions: { parse: [] } }),
      };
    case 'slack':
      return {
        provider: 'slack',
        url: config.url,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: plain(msg) }),
      };
    case 'matrix':
      return {
        provider: 'matrix',
        method: 'PUT',
        // A fresh transaction id per attempt time; Matrix dedupes retries with the same id.
        url: new URL(
          `_matrix/client/v3/rooms/${encodeURIComponent(config.roomId)}/send/m.room.message/hirz-${now}`,
          config.server.endsWith('/') ? config.server : `${config.server}/`,
        ).toString(),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.token}` },
        body: JSON.stringify({ msgtype: 'm.notice', body: plain(msg) }),
      };
    case 'telegram':
      return {
        provider: 'telegram',
        url: `https://api.telegram.org/bot${config.token}/sendMessage`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: config.chatId,
          text: `${msg.title}\n\n${msg.message}\n${msg.url}`,
          disable_web_page_preview: true,
        }),
      };
  }
}

/** Owner-visible, non-secret summary of a channel's target. */
export function targetOf(config: ChannelConfig): string {
  switch (config.type) {
    case 'ntfy':
      return `${new URL(config.server).host}/${config.topic}`;
    case 'webhook': {
      const u = new URL(config.url);
      return `${u.protocol}//${u.host}${u.pathname}`;
    }
    case 'telegram':
      return config.chatId;
    case 'email':
      return config.to;
    case 'gotify':
      return new URL(config.server).host;
    case 'discord':
      return 'discord.com';
    case 'slack':
      return 'hooks.slack.com';
    case 'matrix':
      return `${config.roomId} @ ${new URL(config.server).host}`;
    case 'webpush':
      return config.device
        ? `${config.device} (${new URL(config.endpoint).host})`
        : new URL(config.endpoint).host;
  }
}
