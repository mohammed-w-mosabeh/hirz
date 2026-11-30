import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Finding, HibpDomainList, IdentityList, InfostealerHitList, ProviderList } from '@hirz/shared';
import { ParseError } from '../src/breaches/parse.ts';
import {
  parseHibpDomainBreaches,
  parseHibpDomainStealer,
  parseHibpStealerByEmail,
  parseHudsonRock,
  parseSubscribedDomains,
} from '../src/breaches/stealer-parse.ts';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { addUser, completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Infostealer exposure (ADR 0023). Fake transport only; synthetic data. */

const HIBP_KEY = 'hibp-test-key-0123456789';
const ON_DOMAIN = 'marker.owner@family-domain.test';
const OFF_DOMAIN = 'marker.someone@freemail.test';
const HUDSON_HIT = {
  message: 'synthetic',
  stealers: [
    {
      date_compromised: '2025-03-04T05:06:07.000Z',
      computer_name: 'MARKER-PC',
      operating_system: 'Windows 10 Pro x64',
      malware_path: 'C:\\Users\\MarkerUser\\AppData\\evil.exe',
      ip: '203.0.113.*',
      top_passwords: ['Mark*******'],
      top_logins: ['marker.someone@freemail.test'],
      antiviruses: ['Synthetic AV'],
      total_corporate_services: 2,
      total_user_services: 31,
    },
  ],
  total_corporate_services: 2,
  total_user_services: 31,
};

interface Up {
  calls: TransportRequest[];
  sites: Record<string, string[]>;
  hudson: Record<string, unknown>;
  domains: string[];
  domainBreaches: Record<string, unknown>;
  domainStealer: Record<string, unknown>;
}

function transport(u: Up) {
  const json = (status: number, body?: unknown): TransportResponse => ({
    status,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(body === undefined ? '' : JSON.stringify(body)),
  });
  return async (req: TransportRequest): Promise<TransportResponse> => {
    u.calls.push(req);
    const { hostname, pathname, searchParams } = req.url;
    if (hostname === 'haveibeenpwned.com') {
      if (req.headers['hibp-api-key'] !== HIBP_KEY) return json(401);
      if (pathname === '/api/v3/subscribeddomains')
        return json(
          200,
          u.domains.map((d) => ({ DomainName: d, PwnCount: null })),
        );
      const db = /^\/api\/v3\/breacheddomain\/(.+)$/.exec(pathname);
      if (db) {
        const d = decodeURIComponent(db[1]!);
        if (!u.domains.includes(d)) return json(403);
        return u.domainBreaches[d] ? json(200, u.domainBreaches[d]) : json(404);
      }
      const ds = /^\/api\/v3\/stealerlogsbyemaildomain\/(.+)$/.exec(pathname);
      if (ds) {
        const d = decodeURIComponent(ds[1]!);
        return u.domainStealer[d] ? json(200, u.domainStealer[d]) : json(404);
      }
      const m = /^\/api\/v3\/stealerlogsbyemail\/(.+)$/.exec(pathname);
      if (m) {
        const s = u.sites[decodeURIComponent(m[1]!)];
        return s ? json(200, s) : json(404);
      }
    }
    if (hostname === 'cavalier.hudsonrock.com' && pathname.endsWith('/search-by-email')) {
      const email = searchParams.get('email')!;
      return json(200, u.hudson[email] ?? { message: 'synthetic none', stealers: [] });
    }
    return json(500, {});
  };
}

let h: Harness;
let c: Client;
let userId: string;
let up: Up;

beforeEach(async () => {
  up = {
    calls: [],
    sites: {},
    hudson: {},
    domains: ['family-domain.test'],
    domainBreaches: {},
    domainStealer: {},
  };
  h = await makeHarness({}, { transport: transport(up), rateGateMs: { hibp: 0, xposedornot: 0 } });
  ({ c, userId } = await completeSetup(h));
});
afterEach(async () => h.close());

const enable = (id: string, apiKey?: string) =>
  h.ctx.providers.update(id, { enabled: true, ...(apiKey ? { apiKey } : {}) }, 'test');
const add = async (value: string) =>
  (await c.post('/api/v1/identities', { type: 'email', value })).json() as { id: string };
const hits = async () => ((await c.get('/api/v1/infostealer-hits')).json() as InfostealerHitList).hits;
const openKinds = async () => {
  const ev = await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!);
  return ev.rows.filter((r) => r.status === 'open').map((r) => r.kind);
};

describe('parsers', () => {
  it('HIBP stealer sites and subscribed domains are normalised, deduped and bounded', () => {
    expect(
      parseHibpStealerByEmail(['Netflix.com', 'netflix.com', 'www.spotify.com', 'not a domain', 5]),
    ).toEqual(['netflix.com', 'spotify.com']);
    expect(() => parseHibpStealerByEmail({})).toThrow(ParseError);
    expect(
      parseSubscribedDomains([{ DomainName: 'Example.ORG', PwnCount: 3 }, { DomainName: 'bad' }]),
    ).toEqual(['example.org']);
    expect(() => parseSubscribedDomains([{ nope: 1 }])).toThrow(ParseError);
    expect(parseHibpDomainBreaches({ Alias1: ['Adobe', 'Adobe', ''], bad: 'x' })).toEqual({
      alias1: ['Adobe'],
    });
    expect(parseHibpDomainStealer({ jane: ['netflix.com', 'junk'] })).toEqual({ jane: ['netflix.com'] });
    expect(() => parseHibpDomainBreaches([])).toThrow(ParseError);
  });

  it('Hudson Rock: keeps only date, OS, computer name and counts; fails closed on odd shapes', () => {
    const r = parseHudsonRock(HUDSON_HIT);
    expect(r).toEqual([
      {
        key: '2025-03-04T05:06:07.000Z',
        observedAt: Date.parse('2025-03-04T05:06:07.000Z'),
        os: 'Windows 10 Pro x64',
        computerName: 'MARKER-PC',
        services: { corporate: 2, user: 31 },
      },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/Mark\*|evil\.exe|203\.0\.113|Synthetic AV/);
    expect(parseHudsonRock({ stealers: [] })).toEqual([]);
    for (const bad of [null, [], { message: 'x' }, { stealers: 'x' }])
      expect(() => parseHudsonRock(bad)).toThrow(ParseError);
  });
});

describe('providers', () => {
  it('HIBP stealer reuses the HIBP key, can’t be enabled without it, and Hudson Rock is flagged unverified', async () => {
    const res = await c.req('PUT', '/api/v1/admin/providers/hibp_stealer', { enabled: true });
    expect(res.json().code).toBe('provider_key_required');
    await enable('hibp_account', HIBP_KEY);
    expect((await c.req('PUT', '/api/v1/admin/providers/hibp_stealer', { enabled: true })).statusCode).toBe(
      200,
    );
    expect(
      (await c.req('PUT', '/api/v1/admin/providers/hibp_stealer', { apiKey: 'x'.repeat(20) })).statusCode,
    ).toBe(400);
    const list = (await c.get('/api/v1/providers')).json() as ProviderList;
    expect(list.providers.find((p) => p.id === 'hibp_stealer')).toMatchObject({
      keyFrom: 'hibp_account',
      hasKey: true,
      enabled: true,
      termsVerified: true,
    });
    expect(list.providers.find((p) => p.id === 'hudson_rock')).toMatchObject({
      termsVerified: false,
      enabled: false,
    });
  });
});

describe('infostealer checks', () => {
  it('uses HIBP for verified domains and Hudson Rock for the rest; stores encrypted, drops credentials', async () => {
    await enable('hibp_account', HIBP_KEY);
    await enable('hibp_stealer');
    await enable('hudson_rock');
    await h.ctx.infostealer.syncSubscribedDomains();
    up.sites[ON_DOMAIN] = ['netflix.com', 'example-shop.test'];
    up.hudson[OFF_DOMAIN] = HUDSON_HIT;
    await c.post('/api/v1/accounts', { domain: 'example-shop.test' });
    const a = await add(ON_DOMAIN);
    const b = await add(OFF_DOMAIN);
    await h.ctx.worker.runDue();

    // Each address went to exactly one provider.
    const toHudson = up.calls
      .filter((x) => x.url.hostname === 'cavalier.hudsonrock.com')
      .map((x) => x.url.search);
    expect(toHudson.join()).not.toContain(encodeURIComponent(ON_DOMAIN));
    expect(toHudson.join()).toContain(encodeURIComponent(OFF_DOMAIN));
    const list = await hits();
    expect(list).toHaveLength(2);
    const hibp = list.find((x) => x.identityId === a.id)!;
    expect(hibp.provider).toBe('hibp_stealer');
    expect(hibp.sites.map((s) => s.domain)).toEqual(['example-shop.test', 'netflix.com']);
    expect(hibp.sites.find((s) => s.domain === 'example-shop.test')!.accountId).not.toBeNull();
    const hr = list.find((x) => x.identityId === b.id)!;
    expect(hr).toMatchObject({
      provider: 'hudson_rock',
      computerName: 'MARKER-PC',
      os: 'Windows 10 Pro x64',
    });

    const db = JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM infostealer_hits').all());
    expect(db).not.toMatch(/MARKER-PC|netflix|example-shop/);
    const everything =
      db + JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM jobs').all()) + h.logs.join('\n');
    expect(everything).not.toMatch(/Mark\*|evil\.exe|MarkerUser|203\.0\.113/);
    expect(h.logs.join('\n')).not.toContain(OFF_DOMAIN);

    const ids = (await c.get('/api/v1/identities')).json() as IdentityList;
    expect(ids.stealerCheck).toBe(true);
    expect(ids.identities.find((i) => i.id === b.id)).toMatchObject({
      stealerCheckProvider: 'hudson_rock',
      stealerCheckError: null,
    });
    expect((await openKinds()).filter((k) => k === 'infostealer_hit')).toHaveLength(2);
  });

  it('resolving the finding resolves the hit; new sites reopen it; other users can’t touch it', async () => {
    await enable('hibp_account', HIBP_KEY);
    await enable('hibp_stealer');
    await h.ctx.infostealer.syncSubscribedDomains();
    up.sites[ON_DOMAIN] = ['netflix.com'];
    const a = await add(ON_DOMAIN);
    await h.ctx.worker.runDue();
    const [hit] = await hits();
    const f = ((await c.get('/api/v1/findings')).json().findings as Finding[]).find(
      (x) => x.kind === 'infostealer_hit',
    )!;
    expect(f.subject.id).toBe(hit!.id);
    await c.req('PATCH', `/api/v1/findings/${f.id}`, { action: 'resolve' });
    expect((await hits())[0]!.status).toBe('resolved');
    expect(await openKinds()).not.toContain('infostealer_hit');

    // Same sites again: stays resolved. More sites: reopens.
    await h.ctx.infostealer.checkIdentity(a.id);
    expect((await hits())[0]!.status).toBe('resolved');
    up.sites[ON_DOMAIN] = ['netflix.com', 'spotify.com'];
    await new Promise((r) => setTimeout(r, 5));
    await h.ctx.infostealer.checkIdentity(a.id);
    expect((await hits())[0]).toMatchObject({ status: 'open' });
    expect(await openKinds()).toContain('infostealer_hit');

    const o = await addUser(h);
    expect((await o.c.get('/api/v1/infostealer-hits')).json().hits).toEqual([]);
    expect(
      (await o.c.req('PATCH', `/api/v1/infostealer-hits/${hit!.id}`, { status: 'resolved' })).json().code,
    ).toBe('not_found');
    expect(
      (await c.req('PATCH', `/api/v1/infostealer-hits/${hit!.id}`, { status: 'acknowledged' })).statusCode,
    ).toBe(204);
  });

  it('skips unmonitored identities and addresses no enabled provider covers', async () => {
    await enable('hibp_account', HIBP_KEY);
    await enable('hibp_stealer');
    await h.ctx.infostealer.syncSubscribedDomains();
    const b = await add(OFF_DOMAIN);
    await h.ctx.worker.runDue();
    const ids = (await c.get('/api/v1/identities')).json() as IdentityList;
    expect(ids.identities.find((i) => i.id === b.id)!.stealerCheckError).toBe('no_provider');
    expect(up.calls.some((x) => x.url.pathname.includes('stealerlogs'))).toBe(false);
  });
});

describe('HIBP domain search (admin)', () => {
  it('is admin-only, encrypted at rest, audited, and alerts admins about new pairs after the baseline', async () => {
    await enable('hibp_account', HIBP_KEY);
    expect((await c.post('/api/v1/admin/hibp-domains/check')).json().code).toBe('provider_disabled');
    await enable('hibp_domains');
    await enable('hibp_stealer');
    await h.ctx.providers.update('ntfy', { enabled: true }, 'test');
    await c.post('/api/v1/notifications/channels', {
      name: 'Admin phone',
      config: { type: 'ntfy', topic: 'marker_admin' },
    });
    up.domainBreaches['family-domain.test'] = { markeralias: ['Adobe'] };
    up.domainStealer['family-domain.test'] = { markeralias: ['netflix.com'] };

    expect((await c.post('/api/v1/admin/hibp-domains/check')).statusCode).toBe(202);
    await h.ctx.worker.runDue();
    let list = (await c.get('/api/v1/admin/hibp-domains')).json() as HibpDomainList;
    expect(list.domains).toEqual([
      {
        domain: 'family-domain.test',
        checkedAt: expect.any(Number),
        error: null,
        breaches: [{ alias: 'markeralias', names: ['Adobe'] }],
        stealer: [{ alias: 'markeralias', sites: ['netflix.com'] }],
      },
    ]);
    const raw = JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM hibp_domain_results').all());
    expect(raw).not.toMatch(/markeralias|Adobe|netflix/);
    const notifyJobs = () =>
      (
        h.ctx.h.sqlite!.client.prepare("SELECT payload FROM jobs WHERE kind='notify'").all() as {
          payload: string;
        }[]
      ).map((r) => r.payload);
    expect(notifyJobs().filter((p) => p.includes('domain_breach'))).toHaveLength(0); // baseline

    up.domainBreaches['family-domain.test'] = { markeralias: ['Adobe', 'Gawker'], second: ['Adobe'] };
    await h.ctx.domainSearch.checkDomain('family-domain.test');
    const queued = notifyJobs().filter((p) => p.includes('domain_breach'));
    expect(queued).toHaveLength(1);
    expect(queued.join()).not.toMatch(/markeralias|second|family-domain/);

    // A domain that leaves the verified list loses its stored results.
    up.domains = [];
    await h.ctx.domainSearch.syncAndQueue();
    list = (await c.get('/api/v1/admin/hibp-domains')).json() as HibpDomainList;
    expect(list.domains).toEqual([]);
    expect(h.ctx.h.sqlite!.client.prepare('SELECT count(*) n FROM hibp_domain_results').get()).toEqual({
      n: 0,
    });

    const o = await addUser(h);
    expect((await o.c.get('/api/v1/admin/hibp-domains')).json().code).toBe('forbidden');
    const audit = (await h.ctx.audit.list({ limit: 100 })).map((e) => e.action);
    expect(audit.filter((a) => a === 'hibp_domains.view')).toHaveLength(2);
  });
});
