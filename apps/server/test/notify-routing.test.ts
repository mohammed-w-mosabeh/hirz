import { afterEach, describe, expect, it } from 'vitest';
import { channelConfigSchema, parseAppriseUrl, type ChannelList } from '@hirz/shared';
import {
  buildRequest,
  composeMessage,
  localSeconds,
  quietDelayMs,
  targetOf,
} from '../src/notify/messages.ts';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Routing, quiet hours and the weekly digest (ADR 0016 amendment). No real delivery. */

const HOUR = 3_600_000;

describe('quiet hours (pure)', () => {
  it('handles windows inside a day, across midnight, and time zones', () => {
    const at = (iso: string) => Date.parse(iso);
    expect(localSeconds(at('2026-12-01T21:30:00Z'), 'Asia/Riyadh')).toBe(30 * 60); // 00:30 local
    expect(localSeconds(at('2026-12-01T21:30:00Z'), 'No/Such_Zone')).toBe(21.5 * 3600);
    const night = { start: '22:00', end: '07:00' };
    expect(quietDelayMs(night, 'UTC', at('2026-12-01T23:00:00Z'))).toBe(8 * HOUR);
    expect(quietDelayMs(night, 'UTC', at('2026-12-01T06:30:00Z'))).toBe(0.5 * HOUR);
    expect(quietDelayMs(night, 'UTC', at('2026-12-01T12:00:00Z'))).toBe(0);
    expect(quietDelayMs(night, 'UTC', at('2026-12-01T07:00:00Z'))).toBe(0);
    // 23:00 UTC is 02:00 in Riyadh: 5 hours to go.
    expect(quietDelayMs(night, 'Asia/Riyadh', at('2026-12-01T23:00:00Z'))).toBe(5 * HOUR);
    const lunch = { start: '12:00', end: '13:00' };
    expect(quietDelayMs(lunch, 'UTC', at('2026-12-01T12:15:00Z'))).toBe(0.75 * HOUR);
    expect(quietDelayMs(lunch, 'UTC', at('2026-12-01T13:15:00Z'))).toBe(0);
    expect(quietDelayMs(null, 'UTC', at('2026-12-01T12:15:00Z'))).toBe(0);
  });

  it('digest message carries numbers only', () => {
    const m = composeMessage({
      event: 'digest',
      detail: 'minimal',
      locale: 'en',
      publicUrl: 'https://hirz.example',
      data: { digest: { score: 72, delta: 4, open: 9, fresh: 2 } },
    });
    expect(m.title).toBe('Hirz weekly: score 72 (+4)');
    expect(m.message).toContain('9 open findings, 2 new');
    expect(m.severity).toBe('info');
  });
});

describe('routing and digest', () => {
  let h: Harness;
  let c: Client;
  let userId: string;
  afterEach(async () => h.close());
  const jobs = () =>
    h.ctx.h.sqlite!.client.prepare("SELECT payload, run_at AS runAt FROM jobs WHERE kind='notify'").all() as {
      payload: string;
      runAt: number;
    }[];
  const addChannel = async (topic: string, extra: object = {}) => {
    const res = await c.post('/api/v1/notifications/channels', {
      name: topic,
      minSeverity: 'info',
      config: { type: 'ntfy', topic },
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as ChannelList['channels'][number];
  };

  it('routes by group, holds for quiet hours, lets critical through, digest is opt-in', async () => {
    h = await makeHarness();
    ({ c, userId } = await completeSetup(h));
    await h.ctx.providers.update('ntfy', { enabled: true }, 'test');
    const all = await addChannel('all');
    expect(all.routes).toEqual(['breaches', 'network', 'domains']);
    const net = await addChannel('netonly', { routes: ['network'] });
    // Quiet all day long except one minute: anything non-critical waits.
    const now = new Date();
    const hm = (d: Date) =>
      `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    await h.ctx.users.update(userId, { timezone: 'UTC' });
    const quiet = await addChannel('quiet', {
      quietHours: {
        start: hm(new Date(now.getTime() - 60_000)),
        end: hm(new Date(now.getTime() + 2 * HOUR)),
        allowCritical: true,
      },
    });
    expect(quiet.quietHours).toMatchObject({ allowCritical: true });

    await h.ctx.notify.notify(userId, 'identity_breach', {}, 'k1'); // warning, breaches
    await h.ctx.notify.notify(userId, 'new_device', {}, 'k2'); // warning, network
    await h.ctx.notify.notify(userId, 'infostealer_hit', {}, 'k3'); // critical, breaches
    await h.ctx.notify.notify(userId, 'digest', { digest: { score: 1, delta: 0, open: 0, fresh: 0 } }, 'k4');
    const sent = jobs().map((j) => ({
      ...(JSON.parse(j.payload) as { channelId: string; event: string }),
      runAt: j.runAt,
    }));
    const to = (id: string) =>
      sent
        .filter((s) => s.channelId === id)
        .map((s) => s.event)
        .sort();
    expect(to(all.id)).toEqual(['identity_breach', 'infostealer_hit', 'new_device']);
    expect(to(net.id)).toEqual(['new_device']);
    expect(to(quiet.id)).toEqual(['identity_breach', 'infostealer_hit', 'new_device']);
    const held = sent.filter((s) => s.channelId === quiet.id && s.event !== 'infostealer_hit');
    expect(held.every((s) => s.runAt > Date.now() + HOUR)).toBe(true);
    expect(
      sent.find((s) => s.channelId === quiet.id && s.event === 'infostealer_hit')!.runAt,
    ).toBeLessThanOrEqual(Date.now());

    // Opt into the digest on one channel; it bypasses the severity bar.
    await c.req('PATCH', `/api/v1/notifications/channels/${net.id}`, {
      routes: ['network', 'digest'],
      minSeverity: 'critical',
    });
    expect(
      (await c.req('PATCH', `/api/v1/notifications/channels/${net.id}`, { routes: ['bogus'] })).statusCode,
    ).toBe(400);
    expect(
      (
        await c.req('PATCH', `/api/v1/notifications/channels/${net.id}`, {
          quietHours: { start: '10:00', end: '10:00', allowCritical: false },
        })
      ).statusCode,
    ).toBe(400);
    const n = await h.ctx.digest.numbers(userId);
    expect(n).toMatchObject({ open: expect.any(Number), fresh: expect.any(Number) });
    expect(await h.ctx.digest.send(userId, '2026-11-30')).toBe(1);
    expect(await h.ctx.digest.send(userId, '2026-11-30')).toBe(0); // once per week
    const digest = jobs().map(
      (j) => JSON.parse(j.payload) as { channelId: string; event: string; refs: unknown },
    );
    expect(digest.filter((d) => d.event === 'digest' && d.channelId === net.id)).toHaveLength(1);

    // Schedule: Monday from 09:00 local only.
    const monday9 = Date.parse('2026-11-30T09:05:00Z');
    const plan = async (t: number) => (await Promise.all(h.ctx.digest.schedules.map((s) => s(t)))).flat();
    expect(await plan(monday9)).toEqual([
      { kind: 'digest', payload: { userId, week: '2026-11-30' }, dedupeKey: `digest:${userId}:2026-11-30` },
    ]);
    expect(await plan(Date.parse('2026-11-30T08:55:00Z'))).toEqual([]);
    expect(await plan(Date.parse('2026-12-01T09:05:00Z'))).toEqual([]);
    await h.ctx.users.update(userId, { timezone: 'Asia/Riyadh' });
    expect(await plan(Date.parse('2026-11-30T06:05:00Z'))).toHaveLength(1); // 09:05 in Riyadh
  });
});

describe('more channels and Apprise URLs', () => {
  const DISCORD = 'https://discord.com/api/webhooks/123456789012/abcdefghijklmnopqrstuvwxyz_ABC-123';
  it('parses Apprise URLs into valid channel settings', () => {
    const ok = (u: string) => channelConfigSchema.parse(parseAppriseUrl(u));
    expect(ok('ntfy://alerts')).toEqual({ type: 'ntfy', server: 'https://ntfy.sh', topic: 'alerts' });
    expect(ok('ntfys://tk_abcdefgh@push.example.org/home')).toEqual({
      type: 'ntfy',
      server: 'https://push.example.org',
      topic: 'home',
      token: 'tk_abcdefgh',
    });
    expect(ok('gotifys://gotify.example.org/sub/AbCdEfGh123')).toEqual({
      type: 'gotify',
      server: 'https://gotify.example.org/sub',
      token: 'AbCdEfGh123',
    });
    expect(ok('discord://123456789012/abcdefghijklmnopqrstuvwxyz_ABC-123')).toEqual({
      type: 'discord',
      url: DISCORD,
    });
    expect(ok('slack://T0123ABCD/B0123ABCD/abcdefghijKLMNOP1234')).toMatchObject({ type: 'slack' });
    expect(ok('matrixs://syt_token_abcdef@matrix.example.org/!AbCdEf:example.org')).toEqual({
      type: 'matrix',
      server: 'https://matrix.example.org',
      token: 'syt_token_abcdef',
      roomId: '!AbCdEf:example.org',
    });
    expect(ok('tgram://123456789:AAbbccddeeffgghhiijjkkllmmnnoopp_qq/-100123')).toMatchObject({
      type: 'telegram',
      chatId: '-100123',
    });
    expect(ok('jsons://hooks.example.org/in/abc')).toEqual({
      type: 'webhook',
      url: 'https://hooks.example.org/in/abc',
    });
    expect(ok('mailto://me@example.org')).toEqual({ type: 'email', to: 'me@example.org' });
    for (const bad of ['', 'nonsense', 'pover://x/y', 'discord://onlyone', 'matrix://host/!r:x'])
      expect(parseAppriseUrl(bad), bad).toBeNull();
    expect(channelConfigSchema.safeParse(parseAppriseUrl('discord://1/x')).success).toBe(false);
  });

  it('builds requests: no pings on Discord, PUT for Matrix, token header for Gotify; targets hide secrets', () => {
    const msg = composeMessage({
      event: 'new_device',
      detail: 'minimal',
      locale: 'en',
      publicUrl: 'https://hirz.example',
    });
    const d = buildRequest({ type: 'discord', url: DISCORD }, msg, 1);
    expect(JSON.parse(d.body)).toMatchObject({ allowed_mentions: { parse: [] } });
    const m = buildRequest(
      {
        type: 'matrix',
        server: 'https://matrix.example.org',
        roomId: '!r:example.org',
        token: 'syt_abcdefgh',
      },
      msg,
      7,
    );
    expect(m.method).toBe('PUT');
    expect(m.url).toBe(
      'https://matrix.example.org/_matrix/client/v3/rooms/!r%3Aexample.org/send/m.room.message/hirz-7',
    );
    expect(m.headers.authorization).toBe('Bearer syt_abcdefgh');
    const g = buildRequest({ type: 'gotify', server: 'https://g.example.org', token: 'AbCdEfGh123' }, msg, 1);
    expect(g.url).toBe('https://g.example.org/message');
    expect(g.headers['x-gotify-key']).toBe('AbCdEfGh123');
    expect(targetOf({ type: 'discord', url: DISCORD })).toBe('discord.com');
    expect(targetOf({ type: 'gotify', server: 'https://g.example.org', token: 'AbCdEfGh123' })).not.toContain(
      'AbCd',
    );
  });

  it('delivers through egress with the provider gate', async () => {
    const calls: TransportRequest[] = [];
    const transport = async (r: TransportRequest): Promise<TransportResponse> => {
      calls.push(r);
      return { status: 200, headers: {}, body: Buffer.from('{}') };
    };
    const h = await makeHarness({}, { transport });
    try {
      const { c } = await completeSetup(h);
      const add = () =>
        c.post('/api/v1/notifications/channels', {
          name: 'Room',
          config: {
            type: 'matrix',
            server: 'https://matrix.example.org',
            roomId: '!r:example.org',
            token: 'syt_abcdefgh',
          },
        });
      await h.ctx.providers.update('matrix', { enabled: true }, 'test');
      const ch = (await add()).json() as ChannelList['channels'][number];
      expect(ch).toMatchObject({
        type: 'matrix',
        hasSecret: true,
        target: '!r:example.org @ matrix.example.org',
      });
      const res = (await c.post(`/api/v1/notifications/channels/${ch.id}/test`, {})).json();
      expect(res).toEqual({ ok: true, error: null });
      expect(calls[0]).toMatchObject({ method: 'PUT', provider: 'matrix' });
      await h.ctx.providers.update('matrix', { enabled: false }, 'test');
      expect(
        ((await c.post(`/api/v1/notifications/channels/${ch.id}/test`, {})).json() as { ok: boolean }).ok,
      ).toBe(false);
      expect(calls).toHaveLength(1);
    } finally {
      await h.close();
    }
  });
});
