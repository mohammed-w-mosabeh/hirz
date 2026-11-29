import { createHmac } from 'node:crypto';
import { getTableName } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sqliteSchema } from '@hirz/db';
import type { Channel, ChannelList } from '@hirz/shared';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { buildRequest, composeMessage, meetsSeverity, targetOf } from '../src/notify/messages.ts';
import type { Mailer } from '../src/notify/service.ts';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Notification channels (ADR 0016). Fake transport and mailer only. */

const NTFY_TOKEN = 'tk_marker_ntfy_token_123456';
const TG_TOKEN = '123456789:AAMarkerTelegramTokenValue_abcdefghijk';
const HOOK_SECRET = 'marker-webhook-secret-xyz';
const URL_BASE = 'http://localhost:8080';

describe('messages and requests (pure)', () => {
  it('minimal by default; full adds site and public breach names; locale; control chars stripped', () => {
    const data = { site: 'shop.test', breaches: ['Shop\u0007Leak'] };
    const min = composeMessage({
      event: 'service_breached',
      detail: 'minimal',
      locale: 'en',
      publicUrl: URL_BASE,
      data,
    });
    expect(min.title).toBe('Hirz: a service you use was breached');
    expect(JSON.stringify(min)).not.toContain('shop.test');
    expect(min.url).toBe('http://localhost:8080/findings');
    expect(min.severity).toBe('critical');
    const full = composeMessage({
      event: 'service_breached',
      detail: 'full',
      locale: 'en',
      publicUrl: URL_BASE,
      data,
    });
    expect(full.title).toBe('Hirz: shop.test was breached (Shop Leak)');
    const ar = composeMessage({ event: 'test', detail: 'minimal', locale: 'ar', publicUrl: URL_BASE });
    expect(ar.title).toContain('حِرز');
  });

  it('builds ntfy (JSON to root), webhook and Telegram requests', () => {
    const msg = composeMessage({
      event: 'identity_breach',
      detail: 'minimal',
      locale: 'en',
      publicUrl: URL_BASE,
    });
    const n = buildRequest(
      { type: 'ntfy', server: 'https://ntfy.example/sub/path', topic: 'hirz_alerts', token: NTFY_TOKEN },
      msg,
      0,
    );
    expect(n.url).toBe('https://ntfy.example/');
    expect(n.headers.authorization).toBe(`Bearer ${NTFY_TOKEN}`);
    expect(JSON.parse(n.body)).toMatchObject({
      topic: 'hirz_alerts',
      priority: 3,
      click: 'http://localhost:8080/identities',
    });
    const w = buildRequest({ type: 'webhook', url: 'https://hook.example/x' }, msg, 0);
    expect(JSON.parse(w.body)).toMatchObject({
      event: 'identity_breach',
      severity: 'warning',
      sentAt: '1970-01-01T00:00:00.000Z',
    });
    const t = buildRequest({ type: 'telegram', token: TG_TOKEN, chatId: '-1001' }, msg, 0);
    expect(t.url).toBe(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`);
    expect(JSON.parse(t.body)).toMatchObject({ chat_id: '-1001', disable_web_page_preview: true });
    expect(meetsSeverity('warning', 'critical')).toBe(false);
    expect(meetsSeverity('critical', 'warning')).toBe(true);
    expect(targetOf({ type: 'ntfy', server: 'https://ntfy.sh', topic: 'x', token: NTFY_TOKEN })).toBe(
      'ntfy.sh/x',
    );
    expect(targetOf({ type: 'webhook', url: 'https://h.example/p?k=secret' })).toBe('https://h.example/p');
  });
});

describe('channels API and delivery', () => {
  let h: Harness;
  let c: Client;
  let userId: string;
  let calls: TransportRequest[];
  let reply: (req: TransportRequest) => TransportResponse;
  let mails: Parameters<Mailer['send']>[0][];
  const ok = (): TransportResponse => ({ status: 200, headers: {}, body: Buffer.from('{}') });

  beforeEach(async () => {
    calls = [];
    mails = [];
    reply = ok;
    h = await makeHarness(
      { HIRZ_SMTP_HOST: 'smtp.example', HIRZ_SMTP_FROM: 'hirz@example.test' },
      {
        transport: async (req) => {
          calls.push(req);
          return reply(req);
        },
        mailer: { send: async (m) => void mails.push(m) },
      },
    );
    ({ c, userId } = await completeSetup(h));
  });
  afterEach(async () => h.close());

  const enable = (id: string) => h.ctx.providers.update(id, { enabled: true }, 'test');
  const add = async (body: object) => {
    const res = await c.post('/api/v1/notifications/channels', body);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as Channel;
  };
  const ntfy = (detail = 'minimal', minSeverity = 'warning') =>
    add({
      name: 'Phone',
      detail,
      minSeverity,
      config: { type: 'ntfy', server: 'https://ntfy.example', topic: 'hirz_topic_1', token: NTFY_TOKEN },
    });
  const body = (r: TransportRequest) => JSON.parse(Buffer.from(r.body!).toString('utf8'));

  function dumpDb(): string {
    const client = h.ctx.h.sqlite!.client;
    return Object.values(sqliteSchema)
      .flatMap((t) => client.prepare(`SELECT * FROM "${getTableName(t)}"`).all())
      .map((row) =>
        JSON.stringify(row, (_k, v) =>
          v && typeof v === 'object' && v.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : v,
        ),
      )
      .join('\n');
  }

  async function seedServiceBreach(domain = 'breached.test') {
    const acc = (await c.post('/api/v1/accounts', { domain })).json();
    const catalog = { items: [] as object[] };
    (h.ctx.breachService as unknown as { catalog: unknown }).catalog = {
      fetchCatalog: async () => catalog.items,
    };
    await h.ctx.breachService.syncCatalog(); // baseline
    catalog.items = [
      {
        provider: 'hibp',
        providerKey: 'Breached',
        name: 'Breached',
        title: 'Breached Shop',
        domain,
        breachDate: '2026-11-01',
        addedDate: Date.now(),
        modifiedDate: Date.now(),
        pwnCount: 10,
        dataClasses: ['Passwords'],
        flags: {},
        description: null,
      },
    ];
    await h.ctx.breachService.syncCatalog();
    return acc as { id: string };
  }

  it('channel types stay unavailable until an admin enables them', async () => {
    const list = (await c.get('/api/v1/notifications/channels')).json() as ChannelList;
    expect(list.available).toEqual([]);
    expect(
      (
        await c.post('/api/v1/notifications/channels', { name: 'x', config: { type: 'ntfy', topic: 'abc' } })
      ).json().code,
    ).toBe('provider_disabled');
    await enable('ntfy');
    await enable('email');
    expect(((await c.get('/api/v1/notifications/channels')).json() as ChannelList).available).toEqual([
      'ntfy',
      'email',
    ]);
  });

  it('secrets are write-only and encrypted; test send hits ntfy JSON publishing', async () => {
    await enable('ntfy');
    const ch = await ntfy();
    expect(ch).toMatchObject({
      type: 'ntfy',
      target: 'ntfy.example/hirz_topic_1',
      hasSecret: true,
      detail: 'minimal',
    });
    expect(JSON.stringify((await c.get('/api/v1/notifications/channels')).json())).not.toContain(NTFY_TOKEN);
    expect(dumpDb()).not.toContain(NTFY_TOKEN);
    expect(dumpDb()).not.toContain('hirz_topic_1');

    const res = (await c.post(`/api/v1/notifications/channels/${ch.id}/test`)).json();
    expect(res).toEqual({ ok: true, error: null });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.toString()).toBe('https://ntfy.example/');
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${NTFY_TOKEN}`);
    expect(body(calls[0]!)).toMatchObject({ topic: 'hirz_topic_1', title: 'Hirz: test notification' });
    const after = ((await c.get('/api/v1/notifications/channels')).json() as ChannelList).channels[0]!;
    expect(after.lastSentAt).toBeGreaterThan(0);
    expect(h.logs.join('\n')).not.toContain(NTFY_TOKEN);
  });

  it('a seeded new breach on an account domain triggers a "service breached" ntfy alert (Phase 1 done-when)', async () => {
    await enable('ntfy');
    await ntfy('minimal');
    const full = await ntfy('full');
    await seedServiceBreach();
    await h.ctx.worker.runDue();
    const sent = calls.map(body);
    expect(sent).toHaveLength(2);
    const minimal = sent.find((b) => !b.title.includes('breached.test'))!;
    expect(minimal.title).toBe('Hirz: a service you use was breached');
    expect(minimal.priority).toBe(5);
    expect(JSON.stringify(minimal)).not.toContain('breached.test');
    expect(sent.find((b) => b !== minimal)!.title).toBe('Hirz: breached.test was breached (Breached)');
    // Re-running the sync doesn't alert again.
    await h.ctx.breachService.syncCatalog();
    await h.ctx.worker.runDue();
    expect(calls).toHaveLength(2);
    expect((await h.ctx.notifications.logFor(full.id)).map((l) => [l.event, l.status])).toEqual([
      ['service_breached', 'sent'],
    ]);
  });

  it('respects minimum severity and disabled channels', async () => {
    await enable('ntfy');
    const crit = await ntfy('minimal', 'critical');
    const off = await ntfy('minimal', 'info');
    await c.patch(`/api/v1/notifications/channels/${off.id}`, { enabled: false });
    expect(await h.ctx.notify.notify(userId, 'identity_breach', { identityId: 'x', linkIds: [] }, 'k1')).toBe(
      0,
    );
    expect(await h.ctx.notify.notify(userId, 'service_breached', { findingId: 'f' }, 'k2')).toBe(1);
    expect(crit.minSeverity).toBe('critical');
  });

  it('webhook: HMAC signature; 4xx is permanent, 5xx retries', async () => {
    await enable('webhook');
    const ch = await add({
      name: 'Hook',
      config: { type: 'webhook', url: 'https://hook.example/in', secret: HOOK_SECRET },
    });
    expect((await c.post(`/api/v1/notifications/channels/${ch.id}/test`)).json().ok).toBe(true);
    const req = calls[0]!;
    const raw = Buffer.from(req.body!).toString('utf8');
    expect(req.headers['x-hirz-signature']).toBe(
      `sha256=${createHmac('sha256', HOOK_SECRET).update(raw).digest('hex')}`,
    );
    expect(raw).not.toContain(HOOK_SECRET);

    reply = () => ({ status: 404, headers: {}, body: Buffer.from('') });
    expect((await c.post(`/api/v1/notifications/channels/${ch.id}/test`)).json()).toEqual({
      ok: false,
      error: 'http_404',
    });
    await seedServiceBreach();
    await h.ctx.worker.runDue();
    const jobs = await h.ctx.jobs.list({ status: 'dead' });
    expect(jobs.some((j) => j.kind === 'notify' && j.lastError === 'http_404')).toBe(true);

    reply = () => ({ status: 503, headers: {}, body: Buffer.from('') });
    await c.patch(`/api/v1/notifications/channels/${ch.id}`, { minSeverity: 'info' });
    expect(await h.ctx.notify.notify(userId, 'test', {}, 'retry-me')).toBe(1);
    await h.ctx.worker.runDue();
    const queued = await h.ctx.jobs.list({ status: 'queued' });
    expect(queued.some((j) => j.kind === 'notify' && j.lastError === 'http_503' && j.attempts === 1)).toBe(
      true,
    );
  });

  it('telegram token never reaches logs, DB or the API', async () => {
    await enable('telegram');
    const ch = await add({ name: 'TG', config: { type: 'telegram', token: TG_TOKEN, chatId: '-1001234' } });
    expect(ch).toMatchObject({ target: '-1001234', hasSecret: true });
    reply = () => ({ status: 401, headers: {}, body: Buffer.from('{"ok":false}') });
    expect((await c.post(`/api/v1/notifications/channels/${ch.id}/test`)).json().error).toBe('http_401');
    expect(calls[0]!.url.pathname).toContain(TG_TOKEN);
    expect(h.logs.join('\n')).not.toContain(TG_TOKEN);
    expect(dumpDb()).not.toContain(TG_TOKEN);
    expect(JSON.stringify((await c.get('/api/v1/notifications/channels')).json())).not.toContain(TG_TOKEN);
  });

  it('email goes through the configured mailer, plain text', async () => {
    await enable('email');
    const ch = await add({ name: 'Mail', config: { type: 'email', to: 'me@example.test' } });
    expect((await c.post(`/api/v1/notifications/channels/${ch.id}/test`)).json().ok).toBe(true);
    expect(mails).toEqual([
      expect.objectContaining({
        from: 'hirz@example.test',
        to: 'me@example.test',
        subject: 'Hirz: test notification',
      }),
    ]);
    expect(mails[0]!.text).toContain('http://localhost:8080/settings/notifications');
  });

  it('validates configs and ownership', async () => {
    await enable('ntfy');
    await enable('telegram');
    for (const config of [
      { type: 'ntfy', topic: 'has spaces' },
      { type: 'ntfy', topic: 'ok', server: 'ftp://x.example' },
      { type: 'telegram', token: 'nope', chatId: '1' },
      { type: 'ntfy', topic: 'ok', extra: true },
    ])
      expect((await c.post('/api/v1/notifications/channels', { name: 'x', config })).json().code).toBe(
        'validation',
      );
    const ch = await ntfy();
    h.ctx.h
      .sqlite!.client.prepare("UPDATE notification_channels SET owner_id = 'usr_other' WHERE id = ?")
      .run(ch.id);
    expect((await c.post(`/api/v1/notifications/channels/${ch.id}/test`)).json().code).toBe('not_found');
    expect((await c.req('DELETE', `/api/v1/notifications/channels/${ch.id}`)).json().code).toBe('not_found');
  });

  it('demo mode blocks every channel', async () => {
    const d = await makeHarness({ HIRZ_DEMO_MODE: 'true' }, { mailer: { send: async () => undefined } });
    try {
      expect(await d.ctx.notify.available()).toEqual([]);
    } finally {
      await d.close();
    }
  });
});
