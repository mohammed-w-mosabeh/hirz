import { afterEach, describe, expect, it } from 'vitest';
import type { DomainList } from '@hirz/shared';
import { checkDomain, dmarcVerdict, spfVerdict } from '../src/domains/checks.ts';
import { expiryThreshold, registrable } from '../src/domains/service.ts';
import { parseBootstrap, parseMtaStsPolicy, parseRdap } from '../src/domains/web.ts';
import { MAX_CANDIDATES, permutations } from '../src/domains/lookalike.ts';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import type { TlsInfo } from '../src/egress/tls-probe.ts';
import { purgeUserData } from '../src/data/purge.ts';
import { buildQuery, parseResponse, type DnsAnswer, type DnsType } from '../src/egress/dns.ts';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Owned domains (ADR 0025). Synthetic zone data only; no real DNS. */

type Zone = Record<string, Partial<Record<DnsType, string[] | 'nx' | 'err'>>>;
const fakeDns =
  (zone: Zone, calls: string[] = []) =>
  async (name: string, type: DnsType): Promise<DnsAnswer> => {
    calls.push(`${type} ${name}`);
    const node = zone[name];
    if (!node) return { status: 'nxdomain' };
    const v = node[type];
    if (v === 'nx') return { status: 'nxdomain' };
    if (v === 'err') return { status: 'error' };
    return v?.length ? { status: 'ok', records: v } : { status: 'nodata' };
  };

const GOOD: Zone = {
  'example.org': {
    NS: ['ns1.host.test'],
    TXT: ['v=spf1 include:_spf.mail.test -all', 'other=1'],
    MX: ['10 mx.mail.test'],
    CAA: ['0 issue letsencrypt.org'],
    DS: ['ds'],
  },
  '_dmarc.example.org': { TXT: ['v=DMARC1; p=reject; rua=mailto:d@example.org'] },
  '_mta-sts.example.org': { TXT: ['v=STSv1; id=1'] },
  '_smtp._tls.example.org': { TXT: ['v=TLSRPTv1; rua=mailto:t@example.org'] },
  'google._domainkey.example.org': {
    TXT: ['v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA'],
  },
  'www.example.org': { CNAME: ['example.org'] },
};
const BAD: Zone = {
  'example.net': { NS: ['ns1.host.test'], TXT: ['v=spf1 +all'], MX: ['10 mx.mail.test'] },
  '_dmarc.example.net': { TXT: ['v=DMARC1; p=none'] },
  'www.example.net': { CNAME: ['gone-app.cloudhost.test'] },
  'shop.example.net': { CNAME: ['shop.saas.test'] },
  'shop.saas.test': { A: ['198.51.100.7'] },
};

describe('DNS wire format (DS)', () => {
  it('builds a query and parses NXDOMAIN, answers and junk', () => {
    const q = buildQuery('example.org', 43, 0x1234);
    expect(q.readUInt16BE(0)).toBe(0x1234);
    expect(q.subarray(12, 25).toString('latin1')).toBe('\x07example\x03org\x00');
    expect(() => buildQuery('a..b', 43)).toThrow();
    const resp = (rcode: number, answers: number[]) => {
      const h = Buffer.from(q);
      h.writeUInt16BE(0x8180 | rcode, 2);
      h.writeUInt16BE(answers.length, 6);
      const rrs = answers.map((type) => {
        const rr = Buffer.alloc(2 + 10 + 4);
        rr.writeUInt16BE(0xc00c, 0); // pointer to the question name
        rr.writeUInt16BE(type, 2);
        rr.writeUInt16BE(1, 4);
        rr.writeUInt16BE(4, 10);
        return rr;
      });
      return Buffer.concat([h, ...rrs]);
    };
    expect(parseResponse(resp(3, []), 0x1234, 43)).toEqual({ status: 'nxdomain' });
    expect(parseResponse(resp(0, []), 0x1234, 43)).toEqual({ status: 'nodata' });
    expect(parseResponse(resp(0, [43, 46]), 0x1234, 43)).toEqual({ status: 'ok', records: ['ds'] });
    expect(parseResponse(resp(2, []), 0x1234, 43).status).toBe('error');
    expect(parseResponse(resp(0, [43]), 0x9999, 43).status).toBe('error');
    expect(parseResponse(resp(0, [43]).subarray(0, 30), 0x1234, 43).status).toBe('error');
  });
});

describe('domain checks (pure)', () => {
  it('SPF and DMARC verdicts', () => {
    expect(spfVerdict([]).status).toBe('missing');
    expect(spfVerdict(['v=spf1 -all', 'v=spf1 ~all']).status).toBe('multiple');
    expect(spfVerdict(['v=spf1 mx -all']).status).toBe('ok');
    expect(spfVerdict(['V=SPF1 mx ~all']).status).toBe('softfail');
    expect(spfVerdict(['v=spf1 mx ?all']).status).toBe('permissive');
    expect(spfVerdict(['v=spf1 mx']).status).toBe('permissive');
    expect(spfVerdict(['v=spf1 redirect=_spf.x.test']).status).toBe('ok');
    expect(spfVerdict(['v=spf10 -all']).status).toBe('missing');
    expect(dmarcVerdict([]).status).toBe('missing');
    expect(dmarcVerdict(['v=DMARC1; p=reject']).status).toBe('reject');
    expect(dmarcVerdict(['v=DMARC1;p=Quarantine']).status).toBe('quarantine');
    expect(dmarcVerdict(['v=DMARC1; rua=mailto:x']).status).toBe('invalid');
    expect(dmarcVerdict(['v=DMARC1; p=none', 'v=DMARC1; p=reject']).status).toBe('invalid');
  });

  it('a well-configured domain passes; a bad one fails each check; lookups stay inside the domain', async () => {
    const calls: string[] = [];
    const good = await checkDomain(fakeDns(GOOD, calls), 'example.org', {
      dkimSelectors: [],
      subdomains: [],
      now: 1,
    });
    expect(good).toMatchObject({
      resolves: true,
      mail: true,
      spf: { status: 'ok' },
      dmarc: { status: 'reject' },
      dkim: { found: ['google'], userSelectors: false },
      mtaSts: true,
      tlsRpt: true,
      caa: true,
      dnssec: true,
      dangling: [],
      errors: [],
    });
    // Only names under the domain, plus CNAME targets (to see whether they exist).
    expect(calls.every((c) => / (.*\.)?example\.org$/.test(c))).toBe(true);

    const bad = await checkDomain(fakeDns(BAD), 'example.net', {
      dkimSelectors: ['s2024'],
      subdomains: ['shop.example.net'],
      now: 1,
    });
    expect(bad).toMatchObject({
      spf: { status: 'permissive' },
      dmarc: { status: 'none' },
      dkim: { found: [], checked: ['s2024'], userSelectors: true },
      mtaSts: false,
      caa: false,
      dnssec: false,
      dangling: ['www.example.net'],
    });

    const flaky = await checkDomain(
      fakeDns({ 'example.com': { NS: ['n'], TXT: 'err', DS: 'err' } }),
      'example.com',
      {
        dkimSelectors: [],
        subdomains: [],
        now: 1,
      },
    );
    expect(flaky.errors).toContain('TXT example.com');
    expect(flaky.dnssec).toBeNull();
    // Null MX: receives no mail.
    const nullMx = await checkDomain(fakeDns({ 'example.com': { NS: ['n'], MX: ['0 .'] } }), 'example.com', {
      dkimSelectors: [],
      subdomains: [],
      now: 1,
    });
    expect(nullMx.mail).toBe(false);
  });

  it('only registrable domains', () => {
    expect(registrable('example.co.uk')).toBe('example.co.uk');
    expect(registrable('www.example.co.uk')).toBe('example.co.uk');
    expect(registrable('co.uk')).toBeNull();
    expect(registrable('192.168.1.1')).toBeNull();
  });
});

describe('domains API', () => {
  let h: Harness;
  let c: Client;
  let userId: string;
  afterEach(async () => h.close());
  const list = async () => (await c.get('/api/v1/domains')).json() as DomainList;
  const openKinds = async () =>
    (await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!)).rows
      .filter((r) => r.status === 'open')
      .map((r) => `${r.kind}:${r.subjectId}`);

  it('add, validate, check (off by default), findings, settings, remove, purge', async () => {
    const calls: string[] = [];
    h = await makeHarness({}, { dns: fakeDns({ ...GOOD, ...BAD }, calls) });
    ({ c, userId } = await completeSetup(h));

    expect((await c.post('/api/v1/domains', { name: 'www.example.org' })).statusCode).toBe(400);
    expect((await c.post('/api/v1/domains', { name: 'co.uk' })).statusCode).toBe(400);
    const added = await c.post('/api/v1/domains', { name: 'Example.ORG' });
    expect(added.statusCode, added.body).toBe(200);
    expect((await c.post('/api/v1/domains', { name: 'example.org' })).statusCode).toBe(409);
    await c.post('/api/v1/domains', { name: 'example.net' });
    let l = await list();
    expect(l.checksEnabled).toBe(false);
    expect(l.domains.map((d) => d.name)).toEqual(['example.net', 'example.org']);
    const [net, org] = l.domains as [DomainList['domains'][number], DomainList['domains'][number]];

    // Off by default: no lookups at all.
    expect((await c.post(`/api/v1/domains/${org.id}/check`, {})).statusCode).toBe(409);
    expect(calls).toHaveLength(0);

    await h.ctx.providers.update('domain_checks', { enabled: true }, 'test');
    expect((await c.post(`/api/v1/domains/${org.id}/check`, {})).statusCode).toBe(200);
    expect((await c.post(`/api/v1/domains/${net.id}/check`, {})).statusCode).toBe(200);
    l = await list();
    expect(l.domains.find((d) => d.id === org.id)!.checks).toMatchObject({ spf: { status: 'ok' } });

    const kinds = await openKinds();
    expect(kinds.filter((k) => k.endsWith(org.id))).toEqual([]);
    expect(kinds.filter((k) => k.endsWith(net.id)).sort()).toEqual(
      [
        'dom_caa_missing',
        'dom_dangling_cname',
        'dom_dmarc_weak',
        'dom_dnssec_off',
        'dom_mail_tls',
        'dom_spf_weak',
      ].map((k) => `${k}:${net.id}`),
    );

    // Settings: subdomains must be under the domain; user selectors make a missing DKIM key a finding.
    expect(
      (await c.req('PATCH', `/api/v1/domains/${net.id}`, { subdomains: ['blog.other.test'] })).statusCode,
    ).toBe(400);
    expect(
      (
        await c.req('PATCH', `/api/v1/domains/${net.id}`, {
          dkimSelectors: ['s2024'],
          subdomains: ['shop.example.net'],
        })
      ).statusCode,
    ).toBe(200);
    await c.post(`/api/v1/domains/${net.id}/check`, {});
    expect(await openKinds()).toContain(`dom_dkim_missing:${net.id}`);
    expect(calls).toContain('CNAME shop.example.net');

    // Daily schedule per domain while the provider is on.
    const sched = (await Promise.all(h.ctx.domains.schedules.map((s) => s(Date.now())))).flat();
    expect(sched.map((j) => j.payload)).toEqual(
      expect.arrayContaining([{ domainId: org.id }, { domainId: net.id }]),
    );

    expect((await c.req('DELETE', `/api/v1/domains/${org.id}`)).statusCode).toBe(204);
    expect((await list()).domains).toHaveLength(1);
    await purgeUserData(h.ctx.h, userId);
    expect((await list()).domains).toHaveLength(0);
  });
});

describe('RDAP, TLS and HTTPS checks (2.7b)', () => {
  const DAY = 86_400_000;
  it('parsers and thresholds', () => {
    const b = parseBootstrap({
      services: [
        [
          ['org', 'NGO'],
          ['http://insecure.test/', 'https://rdap.org-registry.test/rdap/'],
        ],
        [['net'], ['http://only-http.test/']],
        'junk',
      ],
    });
    expect(b.get('org')).toBe('https://rdap.org-registry.test/rdap/');
    expect(b.get('ngo')).toBe('https://rdap.org-registry.test/rdap/');
    expect(b.has('net')).toBe(false);
    expect(
      parseRdap({
        events: [
          { eventAction: 'registration', eventDate: '2010-01-01T00:00:00Z' },
          { eventAction: 'expiration', eventDate: '2027-01-02T00:00:00Z' },
        ],
        status: ['active', 'client transfer prohibited'],
      }),
    ).toEqual({ expiresAt: Date.parse('2027-01-02T00:00:00Z'), transferLock: true });
    expect(parseRdap({ status: ['active'] })).toEqual({ expiresAt: null, transferLock: false });
    expect(parseRdap({})).toEqual({ expiresAt: null, transferLock: null });
    expect(parseMtaStsPolicy('version: STSv1\nmode: enforce\nmx: mx.mail.test\nmax_age: 86400')).toBe(
      'enforce',
    );
    expect(parseMtaStsPolicy('version: STSv1\nmode: none')).toBe('none');
    expect(parseMtaStsPolicy('<html>not found</html>')).toBe('missing');
    const now = Date.UTC(2026, 11, 1);
    expect(expiryThreshold(null, now)).toBeNull();
    expect(expiryThreshold(now + 90 * DAY, now)).toBeNull();
    expect(expiryThreshold(now + 45 * DAY, now)).toBe(60);
    expect(expiryThreshold(now + 20 * DAY, now)).toBe(30);
    expect(expiryThreshold(now + 5 * DAY, now)).toBe(7);
    expect(expiryThreshold(now - DAY, now)).toBe(1);
  });

  it('expiry, lock, certificates, HSTS, security.txt, MTA-STS policy; alerts once per threshold', async () => {
    const now = Date.now();
    const zone: Zone = {
      ...GOOD,
      'example.org': { ...GOOD['example.org'], A: ['198.51.100.10'] },
      'www.example.org': { CNAME: ['example.org'], A: ['198.51.100.10'] },
    };
    const reqs: string[] = [];
    const transport = async (req: TransportRequest): Promise<TransportResponse> => {
      reqs.push(req.url.toString());
      const json = (b: unknown): TransportResponse => ({
        status: 200,
        headers: {},
        body: Buffer.from(JSON.stringify(b)),
      });
      const text = (b: string, headers: Record<string, string> = {}): TransportResponse => ({
        status: 200,
        headers,
        body: Buffer.from(b),
      });
      switch (req.url.toString()) {
        case 'https://data.iana.org/rdap/dns.json':
          return json({ services: [[['org'], ['https://rdap.registry.test/']]] });
        case 'https://rdap.registry.test/domain/example.org':
          return json({
            events: [{ eventAction: 'expiration', eventDate: new Date(now + 5 * DAY).toISOString() }],
            status: ['active'],
          });
        case 'https://example.org/':
          return text('<html>', { 'strict-transport-security': 'max-age=300' });
        case 'https://example.org/.well-known/security.txt':
          return { status: 404, headers: {}, body: Buffer.from('') };
        case 'https://mta-sts.example.org/.well-known/mta-sts.txt':
          return text('version: STSv1\nmode: testing\n');
      }
      return { status: 404, headers: {}, body: Buffer.alloc(0) };
    };
    const tlsProbe = async (host: string): Promise<TlsInfo> =>
      host === 'example.org'
        ? { host, valid: true, error: null, validTo: now + 10 * DAY, protocol: 'TLSv1.3' }
        : { host, valid: false, error: 'HOSTNAME_MISMATCH', validTo: now + 80 * DAY, protocol: 'TLSv1.2' };
    const h = await makeHarness({}, { dns: fakeDns(zone), transport, tlsProbe });
    try {
      const { c, userId } = await completeSetup(h);
      await h.ctx.providers.update('domain_checks', { enabled: true }, 'test');
      await h.ctx.providers.update('ntfy', { enabled: true }, 'test');
      await c.post('/api/v1/notifications/channels', {
        name: 'Phone',
        config: { type: 'ntfy', topic: 'marker_dom' },
      });
      await c.post('/api/v1/domains', { name: 'example.org' });
      const id = ((await c.get('/api/v1/domains')).json() as DomainList).domains[0]!.id;

      // RDAP off: no registry traffic.
      await c.post(`/api/v1/domains/${id}/check`, {});
      expect(reqs.some((u) => u.includes('iana') || u.includes('rdap'))).toBe(false);
      let d = ((await c.get('/api/v1/domains')).json() as DomainList).domains[0]!;
      expect(d.checks!.web).toMatchObject({
        rdap: null,
        hsts: false,
        securityTxt: false,
        mtaStsMode: 'testing',
      });
      expect(d.checks!.web!.tls.map((t) => [t.host, t.valid])).toEqual([
        ['example.org', true],
        ['www.example.org', false],
      ]);

      await h.ctx.providers.update('rdap', { enabled: true }, 'test');
      await c.post(`/api/v1/domains/${id}/check`, {});
      d = ((await c.get('/api/v1/domains')).json() as DomainList).domains[0]!;
      expect(d.checks!.web!.rdap).toMatchObject({ transferLock: false });

      const ev = await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!);
      const open = ev.rows.filter((r) => r.status === 'open' && r.subjectId === id);
      expect(open.map((r) => r.kind).sort()).toEqual(
        [
          'dom_cert_expiring',
          'dom_cert_invalid',
          'dom_expiring',
          'dom_hsts_missing',
          'dom_securitytxt_missing',
          'dom_transfer_unlocked',
        ].sort(),
      );
      expect(open.find((r) => r.kind === 'dom_expiring')!.severity).toBe(1000);

      const notifies = () =>
        (
          h.ctx.h.sqlite!.client.prepare("SELECT payload FROM jobs WHERE kind='notify'").all() as {
            payload: string;
          }[]
        )
          .map((r) => JSON.parse(r.payload) as { event: string })
          .filter((p) => p.event === 'domain_expiry' || p.event === 'cert_expiry');
      expect(
        notifies()
          .map((p) => p.event)
          .sort(),
      ).toEqual(['cert_expiry', 'domain_expiry']);
      // The same thresholds again: no new alerts. Payloads name nothing.
      await c.post(`/api/v1/domains/${id}/check`, {});
      expect(notifies()).toHaveLength(2);
      expect(JSON.stringify(notifies())).not.toContain('example.org');
    } finally {
      await h.close();
    }
  });
});

describe('lookalike monitoring (2.7c)', () => {
  it('permutations: every technique, valid labels, never the original, capped', () => {
    const p = permutations('example.org');
    const names = new Set(p.map((c) => c.name));
    expect(names.has('example.org')).toBe(false);
    for (const n of [
      'exmple.org',
      'exaample.org',
      'xeample.org',
      'ex-ample.org',
      'examp1e.org',
      'example.com',
      'example-login.org',
      'examplea.org',
    ])
      expect(names.has(n), n).toBe(true);
    expect(p.some((c) => c.technique === 'idn' && c.name.startsWith('xn--'))).toBe(true);
    expect(p.some((c) => c.technique === 'bitsquatting')).toBe(true);
    expect(p.length).toBeLessThanOrEqual(MAX_CANDIDATES);
    for (const c of p) {
      const label = c.name.split('.')[0]!;
      expect(label).toMatch(/^(?!-)[a-z0-9-]{1,63}(?<!-)$/);
    }
    // Most convincing first: IDN/homoglyph/TLD before additions.
    expect(p.findIndex((c) => c.technique === 'idn')).toBeLessThan(
      p.findIndex((c) => c.technique === 'addition'),
    );
    expect(permutations('co.uk')).toEqual([]);
    expect(permutations('example.co.uk').some((c) => c.name === 'exmple.co.uk')).toBe(true);
  });

  it('baseline, new registrations alert and become findings, gone ones drop; provider watch is alert-only', async () => {
    const zone: Zone = {
      ...GOOD,
      'examp1e.org': { NS: ['ns.evil.test'], A: ['198.51.100.66'] },
      'example.com': { NS: ['ns'] },
    };
    const calls: string[] = [];
    const h = await makeHarness({}, { dns: fakeDns(zone, calls) });
    try {
      const { c, userId } = await completeSetup(h);
      await h.ctx.providers.update('ntfy', { enabled: true }, 'test');
      await c.post('/api/v1/notifications/channels', {
        name: 'Phone',
        config: { type: 'ntfy', topic: 'marker_lk' },
      });
      await c.post('/api/v1/domains', { name: 'example.org' });
      const id = ((await c.get('/api/v1/domains')).json() as DomainList).domains[0]!.id;
      const hits = async () =>
        (await c.get(`/api/v1/domains/${id}/lookalikes`)).json() as {
          hits: { candidate: string }[];
          enabled: boolean;
        };
      const notifies = () =>
        (
          h.ctx.h.sqlite!.client.prepare("SELECT payload FROM jobs WHERE kind='notify'").all() as {
            payload: string;
          }[]
        ).filter((r) => r.payload.includes('lookalike_found'));

      // Off by default: nothing looked up.
      expect(await h.ctx.lookalikes.scanDomain(id)).toBe(0);
      expect((await hits()).enabled).toBe(false);
      expect(calls.filter((x) => !x.endsWith('example.org'))).toHaveLength(0);

      await h.ctx.providers.update('lookalike_watch', { enabled: true }, 'test');
      // Baseline: registered with records → a hit (and finding), but no alert. NS-only example.com isn't a hit.
      expect(await h.ctx.lookalikes.scanDomain(id)).toBe(1);
      expect((await hits()).hits.map((x) => x.candidate)).toEqual(['examp1e.org']);
      expect(notifies()).toHaveLength(0);
      const kinds = async () =>
        (await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!)).rows
          .filter((r) => r.status === 'open' && r.kind === 'dom_lookalike')
          .map((r) => (r.detailsJson as { candidate: string }).candidate);
      expect(await kinds()).toEqual(['examp1e.org']);

      // A new registration alerts; the payload names nothing.
      zone['exarnple.org'] = { NS: ['ns'], MX: ['10 mx.evil.test'] };
      expect(await h.ctx.lookalikes.scanDomain(id)).toBe(1);
      expect(notifies()).toHaveLength(1);
      expect(notifies()[0]!.payload).not.toMatch(/exarnple|example/);
      expect((await kinds()).sort()).toEqual(['examp1e.org', 'exarnple.org']);

      // Gone: no longer listed, finding resolves.
      delete zone['examp1e.org'];
      await h.ctx.lookalikes.scanDomain(id);
      expect((await hits()).hits.map((x) => x.candidate)).toEqual(['exarnple.org']);
      expect(await kinds()).toEqual(['exarnple.org']);

      // Provider watch: critical accounts only, alert-only (no findings), off again forgets.
      await c.post('/api/v1/accounts', { domain: 'bank.test', tier: 'critical' });
      await c.post('/api/v1/accounts', { domain: 'news.test', tier: 'normal' });
      zone['bannk.test'] = { NS: ['ns'], A: ['198.51.100.9'] };
      const w = await c.req('PUT', '/api/v1/lookalikes/providers', { enabled: true });
      expect(w.json()).toMatchObject({ enabled: true, targets: ['bank.test'], hits: [] });
      await h.ctx.lookalikes.scanProviders(userId);
      const watched = (await c.get('/api/v1/lookalikes/providers')).json() as {
        hits: { candidate: string }[];
      };
      expect(watched.hits.map((x) => x.candidate)).toEqual(['bannk.test']);
      expect(await kinds()).toEqual(['exarnple.org']);
      const sched = (await Promise.all(h.ctx.lookalikes.schedules.map((f) => f(Date.now())))).flat();
      expect(sched.map((j) => j.payload)).toEqual(expect.arrayContaining([{ domainId: id }, { userId }]));
      expect((await c.req('PUT', '/api/v1/lookalikes/providers', { enabled: false })).json()).toMatchObject({
        enabled: false,
        hits: [],
      });

      // Removing the domain drops its hits.
      await c.req('DELETE', `/api/v1/domains/${id}`);
      expect(h.ctx.h.sqlite!.client.prepare('SELECT count(*) AS n FROM lookalike_hits').get()).toEqual({
        n: 0,
      });
    } finally {
      await h.close();
    }
  });
});
