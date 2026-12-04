import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Channel } from '@hirz/shared';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { encryptPayload, loadVapid, MAX_PAYLOAD, pushPayload } from '../src/notify/webpush.ts';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Web Push channel (ADR 0048): RFC 8291 payload encryption, RFC 8292 VAPID. Fake transport only. */

/** A browser's side of a subscription. */
function browser() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
    /** What the browser does on receipt (RFC 8291 §3.4). */
    decrypt(body: Buffer): string {
      const salt = body.subarray(0, 16);
      expect(body.readUInt32BE(16)).toBe(4096);
      const idlen = body[20]!;
      const asPublic = body.subarray(21, 21 + idlen);
      const ct = body.subarray(21 + idlen);
      const shared = ecdh.computeSecret(asPublic);
      const info = Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), asPublic]);
      const ikm = Buffer.from(hkdfSync('sha256', shared, auth, info, 32));
      const cek = Buffer.from(
        hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
      );
      const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
      const d = createDecipheriv('aes-128-gcm', cek, nonce);
      d.setAuthTag(ct.subarray(ct.length - 16));
      const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
      expect(plain.at(-1)).toBe(2); // last-record delimiter
      return plain.subarray(0, -1).toString('utf8');
    },
  };
}

function verifyVapid(header: string, endpoint: string) {
  const m = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(header)!;
  expect(m).not.toBeNull();
  const [h, p, s] = m[1]!.split('.');
  const raw = Buffer.from(m[2]!, 'base64url');
  const key = createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: raw.subarray(1, 33).toString('base64url'),
      y: raw.subarray(33).toString('base64url'),
    },
    format: 'jwk',
  });
  const ok = verify(
    'sha256',
    Buffer.from(`${h}.${p}`),
    { key, dsaEncoding: 'ieee-p1363' },
    Buffer.from(s!, 'base64url'),
  );
  expect(ok).toBe(true);
  const claims = JSON.parse(Buffer.from(p!, 'base64url').toString());
  expect(claims.aud).toBe(new URL(endpoint).origin);
  return claims as { aud: string; exp: number; sub: string };
}

describe('Web Push crypto (pure)', () => {
  it('encrypts so only the subscribing browser can read it', () => {
    const b = browser();
    const body = encryptPayload(Buffer.from('{"title":"hi"}'), b.keys);
    expect(b.decrypt(body)).toBe('{"title":"hi"}');
    // Fresh salt and ephemeral key every time.
    expect(encryptPayload(Buffer.from('x'), b.keys).subarray(0, 16)).not.toEqual(body.subarray(0, 16));
    expect(() => browser().decrypt(body)).toThrow();
    expect(() => encryptPayload(Buffer.alloc(MAX_PAYLOAD + 1), b.keys)).toThrow();
    expect(() => encryptPayload(Buffer.from('x'), { ...b.keys, auth: 'AAAA' })).toThrow();
  });

  it('keeps payloads within one record, truncating the text only', () => {
    const p = pushPayload({ title: 'T', message: 'x'.repeat(10_000), url: 'https://h.test/findings' });
    expect(p.length).toBeLessThanOrEqual(MAX_PAYLOAD);
    expect(JSON.parse(p.toString())).toMatchObject({ title: 'T', url: 'https://h.test/findings' });
  });
});

describe('Web Push channel', () => {
  let h: Harness;
  let c: Client;
  let calls: TransportRequest[];
  let status: number;
  beforeEach(async () => {
    calls = [];
    status = 201;
    h = await makeHarness(
      {},
      {
        transport: async (r): Promise<TransportResponse> => {
          calls.push(r);
          return { status, headers: {}, body: Buffer.alloc(0) };
        },
      },
    );
    c = (await completeSetup(h)).c;
  });
  afterEach(async () => h.close());

  const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/MARKER-endpoint-abc123';

  it('is off until the admin enables the provider', async () => {
    expect((await c.get('/api/v1/notifications/webpush-key')).json().code).toBe('provider_disabled');
  });

  it('subscribes a device and delivers an encrypted, VAPID-signed alert', async () => {
    await h.ctx.providers.update('webpush', { enabled: true }, 'test');
    const key = (await c.get('/api/v1/notifications/webpush-key')).json().publicKey as string;
    expect(Buffer.from(key, 'base64url')).toHaveLength(65);
    // Stable across calls and restarts (stored encrypted, never in plaintext).
    expect((await loadVapid(h.ctx.meta, h.ctx.keys.settings)).publicKey).toBe(key);
    expect(await h.ctx.meta.get('webpush.vapid')).not.toContain('PRIVATE KEY');

    const b = browser();
    const bad = await c.post('/api/v1/notifications/channels', {
      name: 'Phone',
      config: { type: 'webpush', endpoint: 'https://push.evil.test/x', keys: b.keys },
    });
    expect(bad.json().code).toBe('validation');

    const res = await c.post('/api/v1/notifications/channels', {
      name: 'Phone',
      config: { type: 'webpush', endpoint: ENDPOINT, keys: b.keys, device: 'Firefox on Android' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const ch = res.json() as Channel;
    expect(ch).toMatchObject({
      type: 'webpush',
      target: 'Firefox on Android (fcm.googleapis.com)',
      hasSecret: true,
    });
    expect(res.body).not.toContain('MARKER-endpoint');
    expect(res.body).not.toContain(b.keys.auth);

    const t = await c.post(`/api/v1/notifications/channels/${ch.id}/test`, {});
    expect(t.json()).toEqual({ ok: true, error: null });
    const call = calls.at(-1)!;
    expect(call.url.href).toBe(ENDPOINT);
    expect(call.provider).toBe('webpush');
    expect(call.headers).toMatchObject({ 'content-encoding': 'aes128gcm', ttl: '86400' });
    const claims = verifyVapid(call.headers.authorization!, ENDPOINT);
    expect(claims.exp * 1000).toBeGreaterThan(Date.now());
    const shown = JSON.parse(b.decrypt(Buffer.from(call.body as Uint8Array)));
    expect(shown).toMatchObject({
      title: expect.stringContaining('Hirz'),
      url: expect.stringMatching(/^http:\/\/localhost:8080\//),
    });
    expect(Buffer.from(call.body as Uint8Array).toString('latin1')).not.toContain('Hirz');
    expect(h.logs.join('\n')).not.toContain(b.keys.auth);
  });

  it('reports an expired subscription as a permanent failure', async () => {
    await h.ctx.providers.update('webpush', { enabled: true }, 'test');
    const ch = (
      await c.post('/api/v1/notifications/channels', {
        name: 'Old phone',
        config: { type: 'webpush', endpoint: ENDPOINT, keys: browser().keys },
      })
    ).json() as Channel;
    status = 410;
    expect((await c.post(`/api/v1/notifications/channels/${ch.id}/test`, {})).json()).toEqual({
      ok: false,
      error: 'http_410',
    });
  });
});
