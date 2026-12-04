import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Domain } from '@hirz/shared';
import type { DnsAnswer, DnsType } from '../../server/src/egress/dns.ts';
import type { TlsInfo } from '../../server/src/egress/tls-probe.ts';
import { completeSetup, makeHarness, ORIGIN, type Client, type Harness } from '../../server/test/harness.ts';
import { domainLines } from '../src/commands.ts';
import type { Deps } from '../src/deps.ts';
import { main } from '../src/main.ts';

/** `hirz scan domain` (ADR 0020 amendment) against an in-process server. Fake DNS, transport and TLS. */

const ZONE: Record<string, Partial<Record<DnsType, string[]>>> = {
  'example.org': { NS: ['ns1.host.test'], TXT: ['v=spf1 -all'], CAA: ['0 issue x'], DS: ['ds'] },
  '_dmarc.example.org': { TXT: ['v=DMARC1; p=reject'] },
};
const dns = async (name: string, type: DnsType): Promise<DnsAnswer> => {
  const v = ZONE[name]?.[type];
  if (!ZONE[name]) return { status: 'nxdomain' };
  return v?.length ? { status: 'ok', records: v } : { status: 'nodata' };
};
const tlsProbe = async (host: string): Promise<TlsInfo> => ({
  host,
  valid: true,
  error: null,
  validTo: Date.UTC(2027, 0, 1),
  protocol: 'TLSv1.3',
});

let h: Harness;
let admin: Client;
let dir: string;
let out: string[];
let err: string[];

const run = (...argv: string[]) => {
  const deps: Deps = {
    env: { HIRZ_DEVICE_FILE: join(dir, 'device.json') },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input));
      const body = typeof init?.body === 'string' ? init.body : undefined;
      const res = await h.app.inject({
        method: (init?.method ?? 'GET') as 'GET',
        url: u.pathname + u.search,
        headers: init?.headers as Record<string, string>,
        ...(body !== undefined ? { payload: body } : {}),
      });
      return new Response(res.statusCode === 204 ? null : res.rawPayload, {
        status: res.statusCode,
        headers: { 'content-type': String(res.headers['content-type'] ?? '') },
      });
    }) as typeof fetch,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    prompt: async () => '',
    isTTY: false,
  };
  return main(argv, deps);
};

beforeEach(async () => {
  h = await makeHarness(
    {},
    {
      dns,
      tlsProbe,
      transport: async () => ({ status: 404, headers: {}, body: Buffer.alloc(0) }),
    },
  );
  ({ c: admin } = await completeSetup(h));
  dir = mkdtempSync(join(tmpdir(), 'hirz-scan-'));
  out = [];
  err = [];
  const res = await admin.post('/api/v1/cli/devices', { name: 'Laptop' });
  writeFileSync(join(dir, 'code'), `${res.json().enrollToken}.${'k'.repeat(43)}\n`);
  expect(await run('login', '--server', ORIGIN, '--code-file', join(dir, 'code'))).toBe(0);
  out = [];
});
afterEach(async () => h.close());

describe('hirz scan domain', () => {
  it('says so when domain checks are off', async () => {
    expect(await run('scan', 'domain', 'example.org')).toBe(4);
    expect(err.at(-1)).toContain('Domain checks are turned off');
    expect((await admin.get('/api/v1/domains')).json().domains).toEqual([]);
  });

  it('adds the domain, checks it now and prints the result; a second scan reuses it', async () => {
    await h.ctx.providers.update('domain_checks', { enabled: true }, 'test');
    expect(await run('scan', 'domain', 'Example.org.')).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('example.org — checked');
    expect(text).toContain('SPF        ok');
    expect(text).toContain('DMARC      reject');
    expect(text).toContain('DNSSEC yes');
    // The web UI sees the same domain and its checks.
    const { domains } = (await admin.get('/api/v1/domains')).json() as { domains: Domain[] };
    expect(domains.map((d) => d.name)).toEqual(['example.org']);
    expect(domains[0]!.checks?.dmarc.status).toBe('reject');

    out = [];
    expect(await run('scan', 'domain', 'example.org', '--json')).toBe(0);
    expect((JSON.parse(out[0]!) as Domain).id).toBe(domains[0]!.id);
    expect((await admin.get('/api/v1/domains')).json().domains).toHaveLength(1);
  });

  it('usage errors and invalid names', async () => {
    expect(await run('scan')).toBe(1);
    expect(await run('scan', 'host', 'example.org')).toBe(1);
    await h.ctx.providers.update('domain_checks', { enabled: true }, 'test');
    expect(await run('scan', 'domain', 'not a domain')).toBe(4);
  });

  it('formats a domain that was never checked', () => {
    expect(domainLines({ name: 'x.test', checks: null } as Domain)).toEqual(['x.test: not checked yet.']);
  });
});
