import { afterEach, describe, expect, it } from 'vitest';
import { USERNAME_SITE_HOSTS, USERNAME_SITES, type FindingList, type HandleReport } from '@hirz/shared';
import { classify } from '../src/handles/service.ts';
import { EgressError } from '../src/egress/egress.ts';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { addUser, completeSetup, makeHarness, type Harness } from './harness.ts';

/** Username exposure (ADR 0034). Synthetic site answers; nothing real is contacted. */

const site = (key: string) => USERNAME_SITES.find((s) => s.key === key)!;

describe('classify (pure)', () => {
  it('handles each check type and treats anything odd as unknown', () => {
    expect(classify(site('github'), 200, '', false)).toBe('found');
    expect(classify(site('github'), 404, '', false)).toBe('missing');
    expect(classify(site('github'), 403, '', false)).toBe('unknown');
    expect(classify(site('github'), 0, '', true)).toBe('unknown'); // redirect on a status site
    expect(classify(site('goodreads'), 0, '', true)).toBe('found');
    expect(classify(site('goodreads'), 200, '', false)).toBe('unknown');
    expect(classify(site('hackernews'), 200, 'No such user.', false)).toBe('missing');
    expect(classify(site('hackernews'), 200, '<b>karma</b>', false)).toBe('found');
    expect(classify(site('hackernews'), 503, '', false)).toBe('unknown');
    expect(classify(site('gitlab'), 200, ' [] ', false)).toBe('missing');
    expect(classify(site('gitlab'), 200, '[{"id":1,"identities":[]}]', false)).toBe('found');
  });
  it('every probe host is on the provider allowlist', () => {
    for (const s of USERNAME_SITES)
      expect(USERNAME_SITE_HOSTS).toContain(new URL(s.probe.replace('{}', 'x')).hostname);
  });
});

describe('handles API', () => {
  let h: Harness;
  afterEach(async () => h.close());

  it('own username identities only, provider-gated, once a day; hits feed a finding until added or dismissed', async () => {
    const urls: string[] = [];
    h = await makeHarness(
      {},
      {
        transport: async (req: TransportRequest): Promise<TransportResponse> => {
          urls.push(req.url.toString());
          const ok = (status: number, body = '') => ({ status, headers: {}, body: Buffer.from(body) });
          switch (req.url.hostname) {
            case 'github.com':
            case 'vimeo.com':
              return ok(200);
            case 'www.goodreads.com':
              throw new EgressError('redirect', 'username_check', req.url.hostname);
            case 'news.ycombinator.com':
              return ok(200, 'No such user.');
            case 'imgur.com':
              return ok(403);
          }
          return ok(404);
        },
      },
    );
    const { c } = await completeSetup(h);
    const handle = (
      (
        await c.post('/api/v1/identities', { type: 'username', value: 'mona-test', label: 'Main handle' })
      ).json() as {
        id: string;
      }
    ).id;
    const email = (
      (await c.post('/api/v1/identities', { type: 'email', value: 'mona@example.test' })).json() as {
        id: string;
      }
    ).id;
    const report = async (cl = c) =>
      (await cl.get(`/api/v1/identities/${handle}/handles`)).json() as HandleReport;

    expect(await report()).toMatchObject({ enabled: false, checkedAt: null, hits: [] });
    expect((await c.post(`/api/v1/identities/${handle}/handles/check`)).json().code).toBe(
      'provider_disabled',
    );
    await h.ctx.providers.update('username_check', { enabled: true }, 'test');
    expect((await c.post(`/api/v1/identities/${email}/handles/check`)).statusCode).toBe(404);

    expect((await c.post(`/api/v1/identities/${handle}/handles/check`)).statusCode).toBe(202);
    await h.ctx.worker.runDue();
    const r = await report();
    expect(r.checkedAt).not.toBeNull();
    expect(r.hits.map((x) => x.site).sort()).toEqual(['github', 'goodreads', 'vimeo']);
    expect(r.unknown).toBe(1); // imgur 403
    expect(urls.every((u) => USERNAME_SITE_HOSTS.includes(new URL(u).hostname))).toBe(true);
    expect(urls).toContain('https://github.com/mona-test');
    // Only site keys are stored, never the handle.
    expect(JSON.stringify(await h.ctx.h.db.select().from(h.ctx.h.t.handleHits))).not.toContain('mona-test');

    // Once a day.
    expect((await c.post(`/api/v1/identities/${handle}/handles/check`)).statusCode).toBe(429);

    const finding = async () =>
      ((await c.get('/api/v1/findings')).json() as FindingList).findings.find(
        (f) => f.kind === 'id_handle_accounts' && f.status === 'open',
      );
    expect(await finding()).toMatchObject({
      subject: { id: handle, label: 'Main handle' },
      details: { count: 3 },
    });
    // An account already in the inventory doesn't count; "not mine" and "added" clear the rest.
    await c.post('/api/v1/accounts', { domain: 'github.com' });
    expect((await report()).hits.find((x) => x.site === 'github')?.inInventory).toBe(true);
    expect((await finding())?.details).toMatchObject({ count: 2 });
    await c.req('PATCH', `/api/v1/identities/${handle}/handles/vimeo`, { status: 'dismissed' });
    await c.req('PATCH', `/api/v1/identities/${handle}/handles/goodreads`, { status: 'added' });
    expect(await finding()).toBeUndefined();
    expect(
      (await c.req('PATCH', `/api/v1/identities/${handle}/handles/myspace`, { status: 'dismissed' }))
        .statusCode,
    ).toBe(400);

    // Another user sees nothing.
    const other = await addUser(h);
    expect((await other.c.get(`/api/v1/identities/${handle}/handles`)).statusCode).toBe(404);
    expect((await other.c.post(`/api/v1/identities/${handle}/handles/check`)).statusCode).toBe(404);

    // Deleting the identity removes its hits.
    await c.req('DELETE', `/api/v1/identities/${handle}`);
    expect(await h.ctx.h.db.select().from(h.ctx.h.t.handleHits)).toEqual([]);
  });
});
