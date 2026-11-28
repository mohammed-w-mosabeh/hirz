import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isBlockedAddress } from '../src/egress/address.ts';
import { Egress, EgressError, HIRZ_USER_AGENT } from '../src/egress/egress.ts';
import { nodeTransport, type Transport, type TransportRequest } from '../src/egress/transport.ts';
import { makeHarness, type Harness } from './harness.ts';

/** SSRF tests for egress (PLAN §5.3, §15; ADR 0009). No real network: fake transport or a local server. */

describe('blocked address ranges', () => {
  const blocked = [
    '127.0.0.1',
    '127.255.255.254',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254', // cloud metadata
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.251',
    '255.255.255.255',
    '198.18.0.1',
    '192.0.2.10',
    '::',
    '::1',
    'fe80::1',
    'fe80::1%eth0',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '2001:db8::1',
    '::ffff:127.0.0.1', // IPv4-mapped
    '::ffff:7f00:1', // IPv4-mapped, hex form
    '::ffff:169.254.169.254',
    '64:ff9b::a00:1', // NAT64 → 10.0.0.1
    '2002:c0a8:0101::1', // 6to4 → 192.168.1.1
    '::127.0.0.1', // IPv4-compatible
    'not-an-ip',
    '',
  ];
  const allowed = [
    '1.1.1.1',
    '8.8.8.8',
    '172.32.0.1',
    '100.128.0.1',
    '2606:4700:4700::1111',
    '64:ff9b::808:808',
  ];

  it.each(blocked)('blocks %s', (ip) => expect(isBlockedAddress(ip)).toBe(true));
  it.each(allowed)('allows %s', (ip) => expect(isBlockedAddress(ip)).toBe(false));
});

describe('egress policy', () => {
  let h: Harness;
  let calls: TransportRequest[];
  let egress: Egress;
  const ok: Transport = async (req) => {
    calls.push(req);
    return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('{"ok":true}') };
  };

  beforeAll(async () => {
    h = await makeHarness();
  });
  afterAll(async () => h.close());
  beforeEach(async () => {
    calls = [];
    egress = new Egress({ providers: h.ctx.providers, enabled: true, transport: ok });
    for (const id of ['pwned_passwords', 'ntfy', 'telegram', 'hibp_account'] as const) {
      await h.ctx.providers.update(id, { enabled: false, apiKey: null }, 'test');
    }
  });

  const code = async (p: Promise<unknown>) => {
    try {
      await p;
      return 'ok';
    } catch (e) {
      return e instanceof EgressError ? e.code : String(e);
    }
  };

  it('refuses every provider until it is enabled (privacy default)', async () => {
    expect(await code(egress.request('pwned_passwords', 'https://api.pwnedpasswords.com/range/ABCDE'))).toBe(
      'provider_disabled',
    );
    expect(calls).toHaveLength(0);
    await h.ctx.providers.update('pwned_passwords', { enabled: true }, 'test');
    expect(await code(egress.request('pwned_passwords', 'https://api.pwnedpasswords.com/range/ABCDE'))).toBe(
      'ok',
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers['user-agent']).toBe(HIRZ_USER_AGENT);
  });

  it('refuses everything when egress is globally disabled (demo mode)', async () => {
    await h.ctx.providers.update('pwned_passwords', { enabled: true }, 'test');
    const off = new Egress({ providers: h.ctx.providers, enabled: false, transport: ok });
    expect(await code(off.request('pwned_passwords', 'https://api.pwnedpasswords.com/range/ABCDE'))).toBe(
      'egress_disabled',
    );
    expect(calls).toHaveLength(0);
  });

  it('enforces the host allowlist, https and default port for fixed-host providers', async () => {
    await h.ctx.providers.update('pwned_passwords', { enabled: true }, 'test');
    const cases: [string, string][] = [
      ['https://evil.example/range/ABCDE', 'host_not_allowed'],
      ['https://api.pwnedpasswords.com.evil.example/', 'host_not_allowed'],
      ['http://api.pwnedpasswords.com/range/ABCDE', 'scheme_not_allowed'],
      ['https://api.pwnedpasswords.com:8443/range/ABCDE', 'host_not_allowed'],
      ['https://user:pw@api.pwnedpasswords.com/', 'credentials_in_url'],
      ['file:///etc/passwd', 'scheme_not_allowed'],
      ['not a url', 'host_not_allowed'],
      ['https://API.PwnedPasswords.com/range/ABCDE', 'ok'],
    ];
    for (const [url, expected] of cases)
      expect(await code(egress.request('pwned_passwords', url)), url).toBe(expected);
  });

  it('rejects unknown providers', async () => {
    // @ts-expect-error unknown id on purpose
    expect(await code(egress.request('nope', 'https://example.com/'))).toBe('provider_unknown');
  });

  it('user-host providers accept http(s) to any public name but not single-label names', async () => {
    await h.ctx.providers.update('ntfy', { enabled: true }, 'test');
    expect(await code(egress.request('ntfy', 'https://ntfy.example.net/topic', { method: 'POST' }))).toBe(
      'ok',
    );
    expect(await code(egress.request('ntfy', 'http://ntfy.example.net:8080/topic'))).toBe('ok');
    expect(await code(egress.request('ntfy', 'http://localhost/topic'))).toBe('host_not_allowed');
    expect(await code(egress.request('ntfy', 'http://router/topic'))).toBe('host_not_allowed');
    expect(await code(egress.request('ntfy', 'gopher://ntfy.example.net/'))).toBe('scheme_not_allowed');
  });

  it('never puts the URL path, query or headers in errors, logs or stored status', async () => {
    await h.ctx.providers.update('telegram', { enabled: true }, 'test');
    const logged: string[] = [];
    const log = {
      debug: (o: object) => logged.push(JSON.stringify(o)),
      warn: (o: object) => logged.push(JSON.stringify(o)),
    };
    const failing = new Egress({
      providers: h.ctx.providers,
      enabled: true,
      log,
      transport: async () => {
        throw new Error('socket hang up on /bot123456:SECRET-TOKEN/sendMessage');
      },
    });
    const err = await failing
      .request('telegram', 'https://api.telegram.org/bot123456:SECRET-TOKEN/sendMessage?chat_id=42', {
        headers: { authorization: 'Bearer HEADER-SECRET' },
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EgressError);
    const status = await h.ctx.providers.get('telegram');
    const haystack = [
      String(err),
      (err as Error).stack,
      JSON.stringify(err),
      status?.lastError,
      ...logged,
    ].join('\n');
    expect(status?.lastError).toBe('network');
    expect(haystack).toContain('api.telegram.org');
    for (const secret of ['SECRET-TOKEN', 'bot123456', 'chat_id', 'HEADER-SECRET', 'sendMessage']) {
      expect(haystack).not.toContain(secret);
    }
  });

  it('records last use and HTTP failures for the privacy page', async () => {
    await h.ctx.providers.update('pwned_passwords', { enabled: true }, 'test');
    const e503 = new Egress({
      providers: h.ctx.providers,
      enabled: true,
      transport: async () => ({ status: 503, headers: {}, body: Buffer.alloc(0) }),
    });
    const r = await e503.json('pwned_passwords', 'https://api.pwnedpasswords.com/range/ABCDE');
    expect(r).toMatchObject({ status: 503, data: undefined });
    const s = await h.ctx.providers.get('pwned_passwords');
    expect(s?.lastError).toBe('http_503');
    expect(s?.lastUsedAt).toBeGreaterThan(Date.now() - 5000);
  });

  it('stores API keys encrypted and bound to the provider id', async () => {
    const KEY = 'hibp-key-marker-0123456789abcdef';
    await h.ctx.providers.update('hibp_account', { apiKey: KEY }, 'test');
    expect(await egress.apiKey('hibp_account')).toBe(KEY);
    const raw = h.ctx.h.sqlite!.client.prepare('SELECT * FROM provider_settings').all();
    expect(
      JSON.stringify(raw, (_k, v) => (v?.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : v)),
    ).not.toContain(KEY);
    // Copying the ciphertext to another provider's row must not decrypt (AAD binds the provider id).
    const row = h.ctx.h
      .sqlite!.client.prepare("SELECT api_key_enc FROM provider_settings WHERE provider='hibp_account'")
      .get() as {
      api_key_enc: Buffer;
    };
    h.ctx.h
      .sqlite!.client.prepare(
        "INSERT OR REPLACE INTO provider_settings (provider, enabled, api_key_enc, updated_at) VALUES ('xposedornot', 0, ?, 0)",
      )
      .run(row.api_key_enc);
    await expect(h.ctx.providers.apiKey('xposedornot')).rejects.toThrow();
    h.ctx.h.sqlite!.client.prepare("DELETE FROM provider_settings WHERE provider='xposedornot'").run();
  });
});

describe('node transport', () => {
  let server: Server;
  let port: number;
  let lastPath = '';

  beforeAll(async () => {
    server = createServer((req, res) => {
      lastPath = req.url ?? '';
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
      } else if (req.url === '/big') {
        res.writeHead(200);
        res.end(Buffer.alloc(64 * 1024));
      } else if (req.url === '/slow') {
        setTimeout(() => res.end('late'), 2000);
      } else {
        res.writeHead(200, { 'content-type': 'text/plain', 'x-ua': req.headers['user-agent'] ?? '' });
        res.end('hello');
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const req = (url: string, over: Partial<TransportRequest> = {}): TransportRequest => ({
    provider: 'ntfy',
    url: new URL(url),
    method: 'GET',
    headers: { 'user-agent': 'test' },
    timeoutMs: 1000,
    maxBytes: 1024,
    ...over,
  });
  const code = (p: Promise<unknown>) =>
    p.then(
      () => 'ok',
      (e: unknown) => (e instanceof EgressError ? e.code : String(e)),
    );

  it('refuses loopback IP literals with the production policy, before connecting', async () => {
    lastPath = '';
    expect(await code(nodeTransport()(req(`http://127.0.0.1:${port}/x`)))).toBe('blocked_address');
    expect(await code(nodeTransport()(req(`http://[::1]:${port}/x`)))).toBe('blocked_address');
    expect(lastPath).toBe('');
  });

  it('refuses hostnames whose DNS answer is private, checked at connect time', async () => {
    // Resolver stands in for an attacker's DNS (rebinding to loopback).
    const t = nodeTransport({
      resolve: ((_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) =>
        cb(null, [{ address: '127.0.0.1', family: 4 }])) as never,
    });
    lastPath = '';
    expect(await code(t(req(`http://rebind.example.test:${port}/x`)))).toBe('blocked_address');
    expect(lastPath).toBe('');
  });

  it('refuses mixed public + private DNS answers', async () => {
    const t = nodeTransport({
      resolve: ((_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) =>
        cb(null, [
          { address: '93.184.215.14', family: 4 },
          { address: '10.0.0.5', family: 4 },
        ])) as never,
    });
    expect(await code(t(req(`http://mixed.example.test:${port}/x`)))).toBe('blocked_address');
  });

  describe('with the test-only address override', () => {
    const t = nodeTransport({ isBlocked: () => false });

    it('performs a request and returns status, headers and body', async () => {
      const res = await t(req(`http://127.0.0.1:${port}/ok`));
      expect(res.status).toBe(200);
      expect(res.body.toString()).toBe('hello');
      expect(res.headers['x-ua']).toBe('test');
    });

    it('does not follow redirects', async () => {
      expect(await code(t(req(`http://127.0.0.1:${port}/redirect`)))).toBe('redirect');
    });

    it('caps response size', async () => {
      expect(await code(t(req(`http://127.0.0.1:${port}/big`)))).toBe('too_large');
    });

    it('times out', async () => {
      expect(await code(t(req(`http://127.0.0.1:${port}/slow`, { timeoutMs: 100 })))).toBe('timeout');
    });

    it('reports DNS failures', async () => {
      const failing = nodeTransport({
        isBlocked: () => false,
        resolve: ((_h: string, _o: unknown, cb: (e: Error) => void) =>
          cb(Object.assign(new Error('nx'), { code: 'ENOTFOUND' }))) as never,
      });
      expect(await code(failing(req(`http://nx.example.test:${port}/`)))).toBe('dns_failed');
    });
  });
});
