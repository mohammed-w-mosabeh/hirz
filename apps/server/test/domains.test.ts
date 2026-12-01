import { afterEach, describe, expect, it } from 'vitest';
import type { DomainList } from '@hirz/shared';
import { checkDomain, dmarcVerdict, spfVerdict } from '../src/domains/checks.ts';
import { registrable } from '../src/domains/service.ts';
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
