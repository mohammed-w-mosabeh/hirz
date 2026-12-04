import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import nodemailer from 'nodemailer';
import {
  CHANNEL_TYPES,
  channelConfigSchema,
  DEFAULT_ROUTES,
  EVENT_GROUP,
  type RouteGroup,
  type ChannelConfig,
  type ChannelType,
  type HirzConfig,
  type Locale,
  type NotifyEvent,
} from '@hirz/shared';
import { EgressError, type Egress } from '../egress/egress.ts';
import { encryptPayload, pushPayload, vapidHeader, type Vapid } from './webpush.ts';
import { toJobError } from '../breaches/providers.ts';
import type { JobQueue, JobRow } from '../jobs/queue.ts';
import { JobError, type JobHandler } from '../jobs/worker.ts';
import type { AccountsRepo } from '../repos/accounts.ts';
import type { FindingsRepo } from '../repos/findings.ts';
import type { IdentitiesRepo } from '../repos/identities.ts';
import { channelAad, type ChannelRow, type NotificationsRepo } from '../repos/notifications.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import type { UserRow, UsersRepo } from '../repos/users.ts';
import {
  buildRequest,
  composeMessage,
  EVENT_SEVERITY,
  meetsSeverity,
  quietDelayMs,
  type EventData,
  type HttpRequest,
  type Message,
} from './messages.ts';

export const JOB_NOTIFY = 'notify';

/** Email transport seam (tests inject a fake). */
export interface Mailer {
  send(mail: { from: string; to: string; subject: string; text: string }): Promise<void>;
}

export function smtpMailer(smtp: NonNullable<HirzConfig['smtp']>): Mailer {
  const password = smtp.passwordFile ? readFileSync(smtp.passwordFile, 'utf8').trim() : smtp.password;
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure === 'tls',
    requireTLS: smtp.secure === 'starttls',
    ignoreTLS: smtp.secure === 'none',
    ...(smtp.user ? { auth: { user: smtp.user, pass: password ?? '' } } : {}),
    connectionTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return {
    async send(mail) {
      await transport.sendMail(mail);
    },
  };
}

type User = Pick<UserRow, 'id' | 'dekWrapped' | 'locale'>;
export type NotifyRefs =
  | { findingId: string }
  | { identityId: string; linkIds: string[] }
  | { digest: { score: number | null; delta: number | null; open: number; fresh: number } }
  | { legacy: { days: number } }
  | Record<string, never>;

export interface NotifyDeps {
  repo: NotificationsRepo;
  users: UsersRepo;
  providers: ProvidersRepo;
  egress: Egress;
  queue: JobQueue;
  findings: FindingsRepo;
  accounts: AccountsRepo;
  identities: IdentitiesRepo;
  publicUrl: string;
  demoMode: boolean;
  smtpFrom?: string;
  mailer?: Mailer;
  encryptFor(user: User, value: string, aad: ReturnType<typeof channelAad>): Promise<Buffer>;
  decryptFor(user: User, blob: Uint8Array, aad: ReturnType<typeof channelAad>): Promise<string>;
  /** The instance's VAPID keys for Web Push (ADR 0048), created on first use. */
  vapid?: () => Promise<Vapid>;
}

/** Notification channels and delivery (PLAN §2.11, ADR 0016). */
export class NotifyService {
  private readonly d: NotifyDeps;
  constructor(deps: NotifyDeps) {
    this.d = deps;
  }

  /** Channel types an admin has turned on (email also needs SMTP). */
  async available(): Promise<ChannelType[]> {
    if (this.d.demoMode || !this.d.egress.enabled) return [];
    const s = await this.d.providers.all();
    const types = CHANNEL_TYPES;
    return types.filter((t) => s.get(t)?.enabled && (t !== 'email' || !!this.d.mailer));
  }

  async seal(user: User, id: string, config: ChannelConfig): Promise<Buffer> {
    return this.d.encryptFor(user, JSON.stringify(config), channelAad(id));
  }

  async open(user: User, row: ChannelRow): Promise<ChannelConfig> {
    return channelConfigSchema.parse(
      JSON.parse(await this.d.decryptFor(user, row.configEnc, channelAad(row.id))),
    );
  }

  /** Queue `event` on every enabled channel of the user that wants its severity. */
  async notify(userId: string, event: NotifyEvent, refs: NotifyRefs, eventKey: string): Promise<number> {
    const key = createHash('sha256').update(eventKey).digest('hex').slice(0, 24);
    const severity = EVENT_SEVERITY[event];
    const group = EVENT_GROUP[event];
    let queued = 0;
    let timeZone: string | undefined;
    const now = Date.now();
    for (const ch of await this.d.repo.forUser(userId)) {
      if (!ch.enabled) continue;
      // Routing (ADR 0016 amendment): the digest is opted into per channel, so it skips the severity bar.
      const routes = (ch.routes as RouteGroup[] | null) ?? DEFAULT_ROUTES;
      if (group && !routes.includes(group)) continue;
      if (event !== 'digest' && !meetsSeverity(severity, ch.minSeverity)) continue;
      // Quiet hours hold the message until the window ends; critical alerts may break through.
      let runAt: number | undefined;
      const q = ch.quietHours;
      if (q && !(severity === 'critical' && q.allowCritical)) {
        timeZone ??= (await this.d.users.byId(userId))?.timezone ?? 'UTC';
        const delay = quietDelayMs(q, timeZone, now);
        if (delay > 0) runAt = now + delay;
      }
      const job = await this.d.queue.enqueue(
        JOB_NOTIFY,
        { channelId: ch.id, event, refs },
        { dedupeKey: `${JOB_NOTIFY}:${ch.id}:${event}:${key}`, maxAttempts: 6, ...(runAt ? { runAt } : {}) },
      );
      if (job) queued++;
    }
    return queued;
  }

  /** Details for "full" messages, resolved at send time from ids. Null = nothing left to tell. */
  private async eventData(user: User, event: NotifyEvent, refs: NotifyRefs): Promise<EventData | null> {
    if (event === 'service_breached' && 'findingId' in refs) {
      const f = await this.d.findings.ownedBy(user.id, refs.findingId);
      if (!f) return null;
      const acc = await this.d.accounts.ownedBy(user.id, f.subjectId.split(':')[0]!);
      const breach = typeof f.detailsJson.breach === 'string' ? f.detailsJson.breach : undefined;
      return { site: acc?.domain, breaches: breach ? [breach] : [] };
    }
    // The digest carries counts only (ADR 0016 amendment).
    if (event === 'digest') return 'digest' in refs ? { digest: refs.digest } : null;
    if (event === 'legacy_warning') return 'legacy' in refs ? { days: refs.legacy.days } : {};
    // Never names sites, devices or the address, whatever the channel's detail level (ADR 0023).
    if (
      event === 'infostealer_hit' ||
      event === 'domain_breach' ||
      event === 'new_device' ||
      event === 'agent_offline' ||
      event === 'domain_expiry' ||
      event === 'cert_expiry' ||
      event === 'lookalike_found'
    )
      return {};
    if (event === 'identity_breach' && 'linkIds' in refs) {
      const ids = new Set(refs.linkIds);
      const links = (await this.d.identities.breachesForUser(user.id)).filter((l) => ids.has(l.link.id));
      if (links.length === 0) return null;
      return { breaches: links.map((l) => l.breach.title) };
    }
    return {};
  }

  /** Why email can't be sent right now, or null when it can (legacy needs it, ADR 0039). */
  async emailBlocker(): Promise<'demo' | 'smtp' | 'email_provider' | null> {
    if (this.d.demoMode) return 'demo';
    if (!this.d.mailer || !this.d.smtpFrom) return 'smtp';
    if (!(await this.d.providers.get('email'))?.enabled) return 'email_provider';
    return null;
  }

  /** Send one email through SMTP (email provider must be on). Throws JobError. */
  async sendEmail(to: string, subject: string, text: string): Promise<void> {
    if (this.d.demoMode) throw new JobError('egress_disabled', { permanent: true });
    if (!this.d.mailer || !this.d.smtpFrom) throw new JobError('smtp_not_configured', { permanent: true });
    if (!(await this.d.providers.get('email'))?.enabled)
      throw new JobError('provider_disabled', { permanent: true });
    try {
      await this.d.mailer.send({ from: this.d.smtpFrom, to, subject, text });
      await this.d.providers.recordUse('email', null);
    } catch {
      await this.d.providers.recordUse('email', 'smtp_failed');
      throw new JobError('smtp_failed');
    }
  }

  /** Deliver one message. Throws JobError (permanent for 4xx and disabled providers). */
  async deliver(config: ChannelConfig, msg: Message, now = Date.now()): Promise<void> {
    if (config.type === 'email') {
      await this.sendEmail(config.to, msg.title, `${msg.message}\n\n${msg.url}\n`);
      return;
    }
    const req =
      config.type === 'webpush'
        ? await this.webPushRequest(config, msg, now)
        : buildRequest(config, msg, now);
    const headers = { ...req.headers };
    if (config.type === 'webhook' && config.secret)
      headers['x-hirz-signature'] =
        `sha256=${createHmac('sha256', config.secret).update(req.body).digest('hex')}`;
    let status: number;
    let retryAfter: string | undefined;
    try {
      const res = await this.d.egress.request(req.provider, req.url, {
        method: req.method ?? 'POST',
        headers,
        body: req.body,
        maxBytes: 64 * 1024,
      });
      status = res.status;
      retryAfter = res.headers['retry-after'];
    } catch (e) {
      throw e instanceof EgressError ? toJobError(e) : new JobError('network');
    }
    if (status >= 200 && status < 300) return;
    if (status === 429) {
      const s = Number(retryAfter);
      throw new JobError('rate_limited', {
        retryAt: now + (Number.isFinite(s) && s > 0 ? s * 1000 : 60_000),
      });
    }
    throw new JobError(`http_${status}`, { permanent: status >= 400 && status < 500 });
  }

  /** VAPID-signed, end-to-end encrypted push message (ADR 0048). */
  private async webPushRequest(
    config: Extract<ChannelConfig, { type: 'webpush' }>,
    msg: Message,
    now: number,
  ): Promise<HttpRequest> {
    if (!this.d.vapid) throw new JobError('provider_disabled', { permanent: true });
    const v = await this.d.vapid();
    const subject = this.d.publicUrl.startsWith('https://') ? this.d.publicUrl : 'mailto:hirz@localhost';
    let body: Buffer;
    try {
      body = encryptPayload(pushPayload(msg), config.keys);
    } catch {
      throw new JobError('bad_subscription', { permanent: true });
    }
    return {
      provider: 'webpush',
      url: config.endpoint,
      headers: {
        authorization: vapidHeader(v, config.endpoint, subject, now),
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(24 * 3600),
        urgency: 'high',
      },
      body,
    };
  }

  /** The VAPID public key the browser subscribes with. */
  async webPushKey(): Promise<string> {
    if (!this.d.vapid) throw new JobError('provider_disabled', { permanent: true });
    return (await this.d.vapid()).publicKey;
  }

  private async record(ch: ChannelRow, event: NotifyEvent, error: string | null, now: number) {
    await this.d.repo.log(ch.id, event, EVENT_SEVERITY[event], error, now);
    await this.d.repo.update(ch.id, error ? { lastError: error } : { lastSentAt: now, lastError: null });
  }

  /** Send a test message right away (no queue) and report the outcome. */
  async test(user: User, ch: ChannelRow, now = Date.now()): Promise<{ ok: boolean; error: string | null }> {
    const msg = composeMessage({
      event: 'test',
      detail: ch.detail,
      locale: user.locale as Locale,
      publicUrl: this.d.publicUrl,
    });
    try {
      await this.deliver(await this.open(user, ch), msg, now);
      await this.record(ch, 'test', null, now);
      return { ok: true, error: null };
    } catch (e) {
      const code = e instanceof JobError ? e.code : 'internal';
      await this.record(ch, 'test', code, now);
      return { ok: false, error: code };
    }
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_NOTIFY]: async (job: JobRow) => {
      const { channelId, event, refs } = job.payload as {
        channelId?: unknown;
        event?: unknown;
        refs?: unknown;
      };
      if (typeof channelId !== 'string' || typeof event !== 'string' || !(event in EVENT_SEVERITY))
        throw new JobError('bad_payload', { permanent: true });
      const ch = await this.d.repo.byId(channelId);
      if (!ch || !ch.enabled) return;
      const user = await this.d.users.byId(ch.ownerId);
      if (!user) return;
      const ev = event as NotifyEvent;
      const data = await this.eventData(user, ev, (refs ?? {}) as NotifyRefs);
      if (data === null) return; // the subject is gone: nothing to alert about
      const msg = composeMessage({
        event: ev,
        detail: ch.detail,
        locale: user.locale as Locale,
        publicUrl: this.d.publicUrl,
        data,
      });
      const now = Date.now();
      try {
        await this.deliver(await this.open(user, ch), msg, now);
        await this.record(ch, ev, null, now);
      } catch (e) {
        await this.record(ch, ev, e instanceof JobError ? e.code : 'internal', now);
        throw e;
      }
    },
  };
}
