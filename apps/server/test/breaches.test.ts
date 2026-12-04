import { readFileSync } from 'node:fs';
import { getTableName } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId, sqliteSchema } from '@hirz/db';
import type { BreachList, IdentityList } from '@hirz/shared';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { JobQueue, retryDelay } from '../src/jobs/queue.ts';
import { JobError, Worker } from '../src/jobs/worker.ts';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Identities, breach checks, catalog sync and jobs (ADR 0010, 0011). Fake transport only. */

const EMAIL = 'Marker.Person+hirz@Example-Mail.test';
const NORMAL = EMAIL.toLowerCase();
const HIBP_KEY = 'hibp-test-key-0123456789';
const catalogJson = readFileSync(new URL('./fixtures/hibp-breaches.json', import.meta.url), 'utf8');

interface Upstream {
  calls: TransportRequest[];
  catalog: unknown;
  hibp: Record<string, { status: number; body?: unknown; headers?: Record<string, string> }>;
  xon: Record<string, unknown>;
}

function fakeTransport(u: Upstream) {
  const json = (status: number, body: unknown, headers: Record<string, string> = {}): TransportResponse => ({
    status,
    headers: { 'content-type': 'application/json', ...headers },
    body: Buffer.from(body === undefined ? '' : JSON.stringify(body)),
  });
  return async (req: TransportRequest): Promise<TransportResponse> => {
    u.calls.push(req);
    const { hostname, pathname } = req.url;
    if (hostname === 'haveibeenpwned.com' && pathname === '/api/v3/breaches') return json(200, u.catalog);
    const acct = /^\/api\/v3\/breachedaccount\/(.+)$/.exec(pathname);
    if (hostname === 'haveibeenpwned.com' && acct) {
      if (req.headers['hibp-api-key'] !== HIBP_KEY) return json(401, { statusCode: 401 });
      const r = u.hibp[decodeURIComponent(acct[1]!)] ?? { status: 404 };
      return json(r.status, r.body, r.headers);
    }
    const x = /^\/v1\/check-email\/(.+)$/.exec(pathname);
    if (hostname === 'api.xposedornot.com' && x) {
      const found = u.xon[decodeURIComponent(x[1]!)];
      return found ? json(200, found) : json(404, { Error: 'Not found' });
    }
    return json(500, {});
  };
}

let h: Harness;
let c: Client;
let up: Upstream;

beforeEach(async () => {
  up = { calls: [], catalog: JSON.parse(catalogJson), hibp: {}, xon: {} };
  h = await makeHarness({}, { transport: fakeTransport(up), rateGateMs: { hibp: 0, xposedornot: 0 } });
  c = (await completeSetup(h)).c;
});
afterEach(async () => h.close());

const enable = async (id: string, apiKey?: string) =>
  h.ctx.providers.update(id, { enabled: true, ...(apiKey ? { apiKey } : {}) }, 'test');

async function addIdentity(client = c, value = EMAIL) {
  const res = await client.post('/api/v1/identities', { type: 'email', value });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { id: string; value: string };
}

describe('job queue', () => {
  it('dedupes, claims once, backs off, dies and can be retried', async () => {
    let now = 1_000_000;
    const q = new JobQueue(h.ctx.h, () => now);
    const id = await q.enqueue('k', { a: 1 }, { dedupeKey: 'k:1', maxAttempts: 2 });
    expect(id).toBeDefined();
    expect(await q.enqueue('k', { a: 1 }, { dedupeKey: 'k:1' })).toBeUndefined();

    const [a, b] = await Promise.all([q.claim('w1'), q.claim('w2')]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const job = (a ?? b)!;
    expect(await q.fail(job, 'network')).toBe('queued');
    expect((await q.get(id!))!.runAt).toBe(now + retryDelay(1));
    expect(await q.claim('w1')).toBeUndefined(); // not due yet
    now += retryDelay(1);
    const again = (await q.claim('w1'))!;
    expect(await q.fail(again, 'network')).toBe('dead');
    expect((await q.get(id!))!).toMatchObject({ status: 'dead', attempts: 2, lastError: 'network' });
    expect(await q.retry(id!)).toBe(true);
    expect((await q.get(id!))!.status).toBe('queued');
  });

  it('recovers jobs whose worker died', async () => {
    let now = 5_000_000;
    const q = new JobQueue(h.ctx.h, () => now);
    await q.enqueue('k', {});
    await q.claim('w1');
    expect(await q.recoverStale()).toBe(0);
    now += 11 * 60_000;
    expect(await q.recoverStale()).toBe(1);
    expect(await q.claim('w2')).toBeDefined();
  });

  it('worker runs handlers, records typed failures and honours Retry-After', async () => {
    const q = new JobQueue(h.ctx.h);
    const seen: string[] = [];
    const w = new Worker({
      queue: q,
      handlers: {
        ok: async (j) => void seen.push(String(j.payload.n)),
        limited: async () => {
          throw new JobError('rate_limited', { retryAt: Date.now() + 120_000 });
        },
        boom: async () => {
          throw new Error('secret upstream detail');
        },
      },
      schedules: [async () => [{ kind: 'ok', payload: { n: 'sched' }, dedupeKey: 'ok:once' }]],
    });
    await q.enqueue('ok', { n: 1 });
    const lim = (await q.enqueue('limited', {}))!;
    const boom = (await q.enqueue('boom', {}))!;
    expect(await w.schedule()).toBe(1);
    expect(await w.schedule()).toBe(0);
    await w.runDue();
    expect(seen.sort()).toEqual(['1', 'sched']);
    expect((await q.get(lim))!.runAt).toBeGreaterThan(Date.now() + 100_000);
    expect((await q.get(boom))!.lastError).toBe('internal');
  });
});

describe('breach checks', () => {
  it('does nothing until a provider is enabled (privacy default)', async () => {
    const idn = await addIdentity();
    await h.ctx.worker.runDue();
    expect(up.calls).toHaveLength(0);
    const list = (await c.get('/api/v1/identities')).json() as IdentityList;
    expect(list.checkProvider).toBeNull();
    expect((await c.post(`/api/v1/identities/${idn.id}/check`)).json().code).toBe('provider_disabled');
  });

  it('syncs the catalog (baseline), checks via HIBP and builds playbooks', async () => {
    await enable('hibp_catalog');
    await enable('hibp_account', HIBP_KEY);
    await h.ctx.breachService.syncCatalog();
    expect(await h.ctx.breaches.count()).toBe(3);

    up.hibp[NORMAL] = { status: 200, body: [{ Name: 'ExampleShop' }, { Name: 'NotInCatalogYet' }] };
    const idn = await addIdentity();
    expect(idn.value).toBe(NORMAL);
    await h.ctx.worker.runDue();

    const call = up.calls.find((x) => x.url.pathname.includes('breachedaccount'))!;
    expect(call.url.searchParams.get('truncateResponse')).toBe('true');
    expect(call.headers['user-agent']).toMatch(/^Hirz\//);

    const { breaches } = (await c.get('/api/v1/breaches')).json() as BreachList;
    expect(breaches.map((b) => b.breach.name).sort()).toEqual(['ExampleShop', 'NotInCatalogYet']);
    const shop = breaches.find((b) => b.breach.name === 'ExampleShop')!;
    expect(shop).toMatchObject({ status: 'open', provider: 'hibp_account', identityId: idn.id });
    expect(shop.breach.detailed).toBe(true);
    expect(shop.playbooks.map((p) => p.key)).toEqual(['password', 'phone', 'general']);
    const stub = breaches.find((b) => b.breach.name === 'NotInCatalogYet')!;
    expect(stub.breach.detailed).toBe(false);
    expect(stub.playbooks.map((p) => p.key)).toEqual(['general']);

    const ids = (await c.get('/api/v1/identities')).json() as IdentityList;
    expect(ids.identities[0]).toMatchObject({
      openBreaches: 2,
      lastCheckProvider: 'hibp_account',
      lastCheckError: null,
    });
    expect(ids.checkProvider).toBe('hibp_account');

    // A later catalog sync fills in the stub instead of duplicating it.
    up.catalog = [
      ...(up.catalog as object[]),
      { Name: 'NotInCatalogYet', Domain: 'late.test', DataClasses: ['Passwords'] },
    ];
    const r = await h.ctx.breachService.syncCatalog();
    expect(r.added).toEqual([]); // already known as a stub
    const after = ((await c.get('/api/v1/breaches')).json() as BreachList).breaches;
    expect(after).toHaveLength(2);
    expect(after.find((b) => b.breach.name === 'NotInCatalogYet')!.breach.detailed).toBe(true);
  });

  it('first catalog sync is a baseline; later additions are reported to the matcher', async () => {
    await enable('hibp_catalog');
    const first = await h.ctx.breachService.syncCatalog();
    expect(first).toMatchObject({ total: 3, added: [] });
    up.catalog = [
      ...(up.catalog as object[]),
      { Name: 'BrandNew', Domain: 'brandnew.test', DataClasses: ['Passwords'] },
    ];
    const second = await h.ctx.breachService.syncCatalog();
    expect(second.added.map((b) => b.id)).toEqual(['hibp:BrandNew']);
  });

  it('falls back to XposedOrNot and maps names to the HIBP catalog', async () => {
    await enable('hibp_catalog');
    await enable('xposedornot');
    await h.ctx.breachService.syncCatalog();
    up.xon[NORMAL] = { breaches: [['exampleshop', 'XonOnly']] };
    await addIdentity();
    await h.ctx.worker.runDue();
    const { breaches } = (await c.get('/api/v1/breaches')).json() as BreachList;
    expect(breaches.map((b) => [b.breach.name, b.breach.detailed]).sort()).toEqual([
      ['ExampleShop', true],
      ['XonOnly', false],
    ]);
    expect(breaches.every((b) => b.provider === 'xposedornot')).toBe(true);
  });

  it('a clean result and repeated checks are idempotent', async () => {
    await enable('xposedornot');
    const idn = await addIdentity();
    await h.ctx.worker.runDue();
    expect(((await c.get('/api/v1/breaches')).json() as BreachList).breaches).toEqual([]);
    up.xon[NORMAL] = { breaches: [['A']] };
    await h.ctx.breachService.checkIdentity(idn.id);
    await h.ctx.breachService.checkIdentity(idn.id);
    expect(((await c.get('/api/v1/breaches')).json() as BreachList).breaches).toHaveLength(1);
  });

  it('maps upstream failures to job outcomes and the identity status', async () => {
    await enable('hibp_account', HIBP_KEY);
    up.hibp[NORMAL] = { status: 429, headers: { 'retry-after': '7' } };
    await addIdentity();
    await h.ctx.worker.runDue();
    let [job] = await h.ctx.jobs.list();
    expect(job).toMatchObject({
      kind: 'breach-check',
      status: 'queued',
      lastError: 'rate_limited',
      attempts: 1,
    });
    expect(job!.runAt).toBeGreaterThan(Date.now() + 5_000);
    expect(((await c.get('/api/v1/identities')).json() as IdentityList).identities[0]!.lastCheckError).toBe(
      'rate_limited',
    );

    // A revoked key: permanent failure, visible to admins.
    await h.ctx.providers.update('hibp_account', { apiKey: 'wrong-key-000000000' }, 'test');
    await h.ctx.jobs.retry(job!.id).catch(() => {});
    h.ctx.h.sqlite!.client.prepare('UPDATE jobs SET run_at = 0').run();
    await h.ctx.worker.runDue();
    [job] = await h.ctx.jobs.list();
    expect(job).toMatchObject({ status: 'dead', lastError: 'auth' });
    const admin = (await c.get('/api/v1/admin/jobs?status=dead')).json();
    expect(admin.jobs[0]).toMatchObject({ kind: 'breach-check', lastError: 'auth' });
    expect(admin.jobs[0].payload).toBeUndefined();
    expect((await c.post(`/api/v1/admin/jobs/${job!.id}/retry`)).statusCode).toBe(204);
  });

  it('schedules a daily check per monitored identity, once', async () => {
    await enable('xposedornot');
    await enable('hibp_catalog');
    const a = await addIdentity();
    const b = await addIdentity(c, 'second@example-mail.test');
    await c.patch(`/api/v1/identities/${b.id}`, { monitor: false });
    h.ctx.h.sqlite!.client.prepare('DELETE FROM jobs').run();
    expect(await h.ctx.worker.schedule()).toBe(8); // catalog + identity a + snapshots (user, household) + drills + agent-offline + achievements + legacy
    expect(await h.ctx.worker.schedule()).toBe(0);
    const kinds = (await h.ctx.jobs.list()).map((j) => j.kind).sort();
    expect(kinds).toEqual([
      'achievements',
      'agent-offline',
      'breach-catalog-sync',
      'breach-check',
      'drill-scheduler',
      'household-score-snapshot',
      'legacy-inactivity',
      'score-snapshot',
    ]);
    const payload = h.ctx.h
      .sqlite!.client.prepare("SELECT payload FROM jobs WHERE kind='breach-check'")
      .get() as {
      payload: string;
    };
    expect(JSON.parse(payload.payload)).toEqual({ identityId: a.id });
  });
});

describe('identities & breaches API', () => {
  it('validates, dedups case-insensitively, updates and deletes', async () => {
    expect((await c.post('/api/v1/identities', { type: 'email', value: 'not-an-email' })).json().code).toBe(
      'validation',
    );
    expect((await c.post('/api/v1/identities', { type: 'phone', value: 'call me' })).json().code).toBe(
      'validation',
    );
    const idn = await addIdentity();
    expect(
      (await c.post('/api/v1/identities', { type: 'email', value: EMAIL.toUpperCase() })).json().code,
    ).toBe('conflict');
    const res = await c.patch(`/api/v1/identities/${idn.id}`, { label: 'Work', monitor: false });
    expect(res.json()).toMatchObject({ label: 'Work', monitor: false });
    expect((await c.req('DELETE', `/api/v1/identities/${idn.id}`)).statusCode).toBe(204);
    expect(((await c.get('/api/v1/identities')).json() as IdentityList).identities).toEqual([]);
  });

  it('acknowledges and resolves breaches with history', async () => {
    await enable('xposedornot');
    up.xon[NORMAL] = { breaches: [['A']] };
    await addIdentity();
    await h.ctx.worker.runDue();
    const [b] = ((await c.get('/api/v1/breaches')).json() as BreachList).breaches;
    expect((await c.patch(`/api/v1/identity-breaches/${b!.id}`, { status: 'acknowledged' })).statusCode).toBe(
      204,
    );
    expect((await c.patch(`/api/v1/identity-breaches/${b!.id}`, { status: 'resolved' })).statusCode).toBe(
      204,
    );
    const [after] = ((await c.get('/api/v1/breaches')).json() as BreachList).breaches;
    expect(after!.history.map((x) => x.status)).toEqual(['open', 'acknowledged', 'resolved']);
    expect(after!.resolvedAt).toBeGreaterThan(0);
    expect(((await c.get('/api/v1/breaches?status=open')).json() as BreachList).breaches).toEqual([]);
    expect(((await c.get('/api/v1/identities')).json() as IdentityList).identities[0]!.openBreaches).toBe(0);
    expect((await c.patch(`/api/v1/identity-breaches/${b!.id}`, { status: 'gone' })).json().code).toBe(
      'validation',
    );
  });

  it("users can't see or touch each other's identities or breaches", async () => {
    await enable('xposedornot');
    up.xon[NORMAL] = { breaches: [['A']] };
    const idn = await addIdentity();
    await h.ctx.worker.runDue();
    const [b] = ((await c.get('/api/v1/breaches')).json() as BreachList).breaches;

    const other = await memberClient(h);
    expect(((await other.get('/api/v1/identities')).json() as IdentityList).identities).toEqual([]);
    expect(((await other.get('/api/v1/breaches')).json() as BreachList).breaches).toEqual([]);
    for (const [m, url, body] of [
      ['PATCH', `/api/v1/identities/${idn.id}`, { label: 'x' }],
      ['DELETE', `/api/v1/identities/${idn.id}`, undefined],
      ['POST', `/api/v1/identities/${idn.id}/check`, undefined],
      ['PATCH', `/api/v1/identity-breaches/${b!.id}`, { status: 'resolved' }],
    ] as const) {
      expect((await other.req(m, url, body)).json().code, `${m} ${url}`).toBe('not_found');
    }
    // The same email for another user is a separate identity (blind index scoped per user).
    expect((await other.post('/api/v1/identities', { type: 'email', value: EMAIL })).statusCode).toBe(200);
    expect((await other.get('/api/v1/admin/jobs')).json().code).toBe('forbidden');
  });

  it('never stores, logs or queues the email or API key in plaintext', async () => {
    await enable('hibp_catalog');
    await enable('hibp_account', HIBP_KEY);
    up.hibp[NORMAL] = { status: 500 };
    await addIdentity();
    await h.ctx.worker.runDue();
    const db = dumpDb(h);
    const logs = h.logs.join('\n');
    for (const secret of [NORMAL, EMAIL, encodeURIComponent(NORMAL), HIBP_KEY]) {
      expect(db, 'db').not.toContain(secret);
      expect(logs, 'logs').not.toContain(secret);
    }
    // The provider did receive it (that's the disclosed behaviour) — only in the request path.
    expect(up.calls.some((x) => decodeURIComponent(x.url.pathname).includes(NORMAL))).toBe(true);
  });
});

function dumpDb(hh: Harness): string {
  const client = hh.ctx.h.sqlite!.client;
  return Object.values(sqliteSchema)
    .flatMap((t) => client.prepare(`SELECT * FROM "${getTableName(t)}"`).all())
    .map((row) =>
      JSON.stringify(row, (_k, v) => (v?.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : v)),
    )
    .join('\n');
}

async function memberClient(hh: Harness): Promise<Client> {
  const { generateKey, wrapKey } = await import('@hirz/crypto');
  const id = newId('usr');
  await hh.ctx.users.insert({
    id,
    handle: `m${id
      .slice(-6)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, 'x')}`,
    displayName: 'Member',
    role: 'user',
    locale: 'en',
    timezone: 'UTC',
    theme: 'system',
    numerals: 'latn',
    threatProfile: 'everyday',
    dekWrapped: Buffer.from(
      await wrapKey(hh.ctx.keys.kek, await generateKey(), { table: 'users', rowId: id }),
    ),
    csSalt: null,
    csMode: 'none',
    settingsJson: {},
    createdAt: Date.now(),
    lastActiveAt: null,
  });
  const { id: sid, row } = await hh.ctx.sessions.create(id, { reauth: true });
  const cl = hh.client();
  cl.cookies.set('hirz_sid', sid);
  cl.csrf = row.csrfToken;
  return cl;
}
