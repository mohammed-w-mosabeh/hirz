import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pluginManifestSchema, pluginProviderDef, type PluginManifest } from '@hirz/shared';
import { RateGate } from '../src/breaches/providers.ts';
import { isBlockedAddress } from '../src/egress/address.ts';
import { Egress } from '../src/egress/egress.ts';
import { nodeTransport, type Transport } from '../src/egress/transport.ts';
import { JobError } from '../src/jobs/worker.ts';
import { PluginBreachProvider } from '../src/provider-plugins/breach.ts';
import type { ProvidersRepo } from '../src/repos/providers.ts';

/**
 * Provider plugin egress, end to end (pre-launch hardening, ADR 0050): manifest → PluginBreachProvider →
 * Egress policy → the real node transport, with an attacker-controlled DNS resolver and a local HTTP
 * server standing in for the plugin's host. Nothing leaves the machine.
 *
 * The plugin's https URL on :443 is rewritten to the local server's http port just before the real
 * transport runs, so DNS, address, redirect and size rules are exercised exactly as in production.
 */

const HOST = 'api.leakcheck.example';
const OTHER = 'cdn.leakcheck.example';
const KEY = 'k-MARKER-77a1';

function manifest(over: Partial<PluginManifest['request']> = {}): PluginManifest {
  return pluginManifestSchema.parse({
    hirzPlugin: 1,
    id: 'leakcheck',
    kind: 'breach_account',
    name: { en: 'Leak Check' },
    purpose: { en: 'Breach lookups.' },
    sends: { en: 'Email addresses.' },
    hosts: [HOST, OTHER],
    termsUrl: 'https://leakcheck.example/terms',
    apiKey: 'required',
    rateLimitMs: 250,
    request: {
      url: `https://${HOST}/v2/lookup?email={email}`,
      headers: { 'X-Api-Key': '{apiKey}' },
      ...over,
    },
    response: { notFound: [404], breachNames: 'result[].name' },
  });
}

/** Stand-in for the public internet: 127.0.0.1 plays a public address, real policy for everything else. */
const testBlocked = (ip: string) => (ip === '127.0.0.1' ? false : isBlockedAddress(ip));

describe('provider plugin egress (real transport, hostile DNS)', () => {
  let server: Server;
  let port: number;
  let hits: { path: string; host: string; key: string | undefined }[];
  let handler: (req: IncomingMessage, res: ServerResponse) => void;
  /** Answers per hostname; a function gets the lookup count so answers can change between lookups. */
  let dns: Record<string, (n: number) => { address: string; family: number }[]>;
  let lookups: Record<string, number>;
  let enabled: boolean;

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push({
        path: req.url ?? '',
        host: req.headers.host ?? '',
        key: req.headers['x-api-key'] as string | undefined,
      });
      handler(req, res);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  beforeEach(() => {
    hits = [];
    lookups = {};
    enabled = true;
    dns = {
      [HOST]: () => [{ address: '127.0.0.1', family: 4 }],
      [OTHER]: () => [{ address: '127.0.0.1', family: 4 }],
    };
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: [{ name: 'Adobe' }] }));
    };
  });

  const resolve = ((host: string, _o: unknown, cb: (e: Error | null, a?: unknown) => void) => {
    lookups[host] = (lookups[host] ?? 0) + 1;
    const answer = dns[host];
    if (!answer) return cb(Object.assign(new Error('nx'), { code: 'ENOTFOUND' }));
    cb(null, answer(lookups[host]));
  }) as never;

  function provider(m = manifest()) {
    const inner = nodeTransport({ isBlocked: testBlocked, resolve });
    const transport: Transport = (r) =>
      inner({ ...r, url: new URL(`http://${r.url.hostname}:${port}${r.url.pathname}${r.url.search}`) });
    const providers = {
      get: async () => ({ enabled }),
      apiKey: async () => KEY,
      recordUse: async () => {},
    } as unknown as ProvidersRepo;
    const def = pluginProviderDef(m);
    const egress = new Egress({ providers, enabled: true, transport, plugins: { def: () => def } });
    return new PluginBreachProvider(def.id as `plugin:${string}`, m, egress, new RateGate(0));
  }
  const code = (p: Promise<unknown>) =>
    p.then(
      (v) => ({ ok: v }),
      (e: unknown) => (e instanceof JobError ? e.code : `unexpected: ${String(e)}`),
    );

  it('baseline: reaches the declared host with the key and the encoded email', async () => {
    expect(await code(provider().breachesFor('a+b@example.test'))).toEqual({ ok: ['Adobe'] });
    expect(hits).toEqual([
      { path: '/v2/lookup?email=a%2Bb%40example.test', host: expect.any(String), key: KEY },
    ]);
  });

  describe('DNS rebinding', () => {
    it('refuses a declared host whose DNS answer is private (checked when connecting)', async () => {
      for (const address of ['10.0.0.5', '169.254.169.254', '192.168.1.1', '100.64.0.1', '0.0.0.0']) {
        dns[HOST] = () => [{ address, family: 4 }];
        expect(await code(provider().breachesFor('x@example.test'))).toBe('blocked_address');
      }
      expect(hits).toEqual([]);
    });

    it('re-resolves for every request: public first, then rebound to private, is refused', async () => {
      dns[HOST] = (n) => [{ address: n === 1 ? '127.0.0.1' : '169.254.169.254', family: 4 }];
      const p = provider();
      expect(await code(p.breachesFor('x@example.test'))).toEqual({ ok: ['Adobe'] });
      expect(await code(p.breachesFor('x@example.test'))).toBe('blocked_address');
      expect(lookups[HOST]).toBe(2);
      expect(hits).toHaveLength(1);
    });

    it('refuses the whole host when any one record is private (mixed answers)', async () => {
      dns[HOST] = () => [
        { address: '127.0.0.1', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ];
      expect(await code(provider().breachesFor('x@example.test'))).toBe('blocked_address');
      expect(hits).toEqual([]);
    });
  });

  describe('IPv6 and IPv4-mapped answers', () => {
    it.each([
      ['::1', 6],
      ['::ffff:127.0.0.1', 6],
      ['::ffff:7f00:1', 6],
      ['::ffff:10.0.0.5', 6],
      ['::ffff:a9fe:a9fe', 6], // 169.254.169.254, hex form
      ['::127.0.0.1', 6], // IPv4-compatible
      ['64:ff9b::a9fe:a9fe', 6], // NAT64 → metadata
      ['64:ff9b:1::a00:5', 6], // local-use NAT64 → 10.0.0.5
      ['2002:a9fe:a9fe::1', 6], // 6to4 → metadata
      ['fe80::1', 6],
      ['fe80::1%eth0', 6],
      ['fd00::1', 6],
      ['fec0::1', 6],
      ['ff02::1', 6],
      ['2001:db8::1', 6],
      ['2001:0:4136:e378:8000:63bf:3fff:fdd2', 6], // Teredo
    ])('refuses %s', async (address, family) => {
      dns[HOST] = () => [{ address, family }];
      expect(await code(provider().breachesFor('x@example.test'))).toBe('blocked_address');
      expect(hits).toEqual([]);
    });

    it('refuses a dual-stack answer whose AAAA is private even if the A is public', async () => {
      dns[HOST] = () => [
        { address: '127.0.0.1', family: 4 },
        { address: '::ffff:192.168.0.1', family: 6 },
      ];
      expect(await code(provider().breachesFor('x@example.test'))).toBe('blocked_address');
    });
  });

  describe('redirects', () => {
    it.each([
      ['off the declared hosts', 'https://evil.example/steal'],
      ['to cloud metadata', 'http://169.254.169.254/latest/meta-data/'],
      ['to another declared host', `https://${OTHER}/v2/lookup?email=x`],
      ['to the same host', `https://${HOST}/v3/lookup`],
    ])(
      'never follows a redirect %s, and reports an error rather than "no breaches"',
      async (_l, location) => {
        for (const status of [301, 302, 303, 307, 308]) {
          hits = [];
          handler = (_req, res) => res.writeHead(status, { location }).end();
          expect(await code(provider().breachesFor('x@example.test'))).toBe('redirect');
          expect(hits).toHaveLength(1);
        }
      },
    );
  });

  describe('oversized responses', () => {
    const big = 1024 * 1024 + 1;

    it('stops reading past 1 MiB (with Content-Length)', async () => {
      handler = (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(big) });
        res.end(Buffer.alloc(big, 0x20));
      };
      expect(await code(provider().breachesFor('x@example.test'))).toBe('too_large');
    });

    it('stops reading past 1 MiB (chunked, no length)', async () => {
      handler = (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        const chunk = Buffer.alloc(64 * 1024, 0x20);
        let sent = 0;
        const pump = () => {
          while (sent < 4 * 1024 * 1024) {
            sent += chunk.length;
            if (!res.write(chunk)) return res.once('drain', pump);
          }
          res.end();
        };
        res.on('error', () => {});
        pump();
      };
      expect(await code(provider().breachesFor('x@example.test'))).toBe('too_large');
    });

    it('a truncated body is an error, never "no breaches"', async () => {
      handler = (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"result":');
      };
      expect(await code(provider().breachesFor('x@example.test'))).toBe('bad_response');
    });

    it('a huge but well-formed name list is bounded', async () => {
      handler = (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ result: Array.from({ length: 3000 }, (_, i) => ({ name: `B${i}` })) }));
      };
      const r = await code(provider().breachesFor('x@example.test'));
      expect(typeof r === 'object' && r.ok).toHaveLength(1000);
    });
  });

  describe('what the plugin can put on the wire', () => {
    it('keeps a hostile email inside the path segment / query (no traversal, no host change)', async () => {
      const p = provider(manifest({ url: `https://${HOST}/v2/{email}` }));
      await code(p.breachesFor('x/../../admin?y=1#@evil.example'));
      expect(hits).toHaveLength(1);
      expect(hits[0]!.path).toBe('/v2/x%2F..%2F..%2Fadmin%3Fy%3D1%23%40evil.example');
    });

    it('sends nothing at all when the provider is switched off', async () => {
      enabled = false;
      expect(await code(provider().breachesFor('x@example.test'))).toBe('provider_disabled');
      expect(hits).toEqual([]);
      expect(lookups).toEqual({});
    });
  });
});

describe('manifest hosts that could point inward are refused at load', () => {
  const base = (hosts: string[], url: string) => ({
    hirzPlugin: 1,
    id: 'p',
    kind: 'breach_account',
    name: { en: 'P' },
    purpose: { en: 'P' },
    sends: { en: 'P' },
    hosts,
    termsUrl: 'https://p.example/terms',
    apiKey: 'none',
    request: { url, headers: {} },
    response: { breachNames: '[]' },
  });
  it.each([
    '127.0.0.1',
    '169.254.169.254',
    '2130706433', // decimal 127.0.0.1
    '0x7f000001',
    '0x7f.0.0.1',
    '127.1',
    '[::1]',
    '::ffff:127.0.0.1',
    'localhost',
    'api.localhost',
    'metadata.google.internal',
    'nas.home',
    'router.lan',
    '1.0.0.127.in-addr.arpa',
    'api.leakcheck.example.', // trailing dot: a different name to the allowlist
    'API.LEAKCHECK.EXAMPLE',
    'аpi.leakcheck.example', // Cyrillic а
    'xn--',
    '-bad.example',
  ])('refuses host %s', (h) => {
    const url = `https://${h.includes(':') && !h.startsWith('[') ? `[${h}]` : h}/v/{email}`;
    expect(pluginManifestSchema.safeParse(base([h], url)).success).toBe(false);
  });

  it('refuses a URL whose parsed host differs from the declared one', () => {
    for (const url of [
      'https://api.leakcheck.example@evil.example/{email}',
      'https://evil.example#@api.leakcheck.example/{email}',
      'https://api.leakcheck.example.evil.example/{email}',
      'https://api.leakcheck.example:443@evil.example/{email}',
      'https://0x7f000001/{email}',
    ]) {
      expect(pluginManifestSchema.safeParse(base(['api.leakcheck.example'], url)).success, url).toBe(false);
    }
  });
});
