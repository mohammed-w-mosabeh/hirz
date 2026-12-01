import { afterEach, describe, expect, it } from 'vitest';
import type { AccountList, FindingList } from '@hirz/shared';
import { DatasetParseError, parseJdm } from '../src/accounts/datasets.ts';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/** Dormant accounts and JustDeleteMe deletion links (ADR 0028). Synthetic dataset. */

const JDM = [
  {
    name: 'Shop',
    url: 'https://shop.example/account/delete',
    difficulty: 'easy',
    domains: ['shop.example', 'www.shop2.example'],
  },
  {
    name: 'Forum',
    url: 'http://forum.example/delete',
    difficulty: 'hard',
    domains: ['forum.example'],
    email: 'privacy@forum.example',
  },
  { name: 'Dup', url: 'https://other.example/', difficulty: 'easy', domains: ['shop.example'] },
  {
    name: 'Bad',
    url: 'javascript:alert(1)',
    difficulty: 'impossible',
    domains: ['bad.example', 'not a domain'],
  },
  { name: 'Unknown', url: 'https://x.example', difficulty: 'whatever', domains: ['x.example'] },
  'junk',
];

describe('JustDeleteMe parser', () => {
  it('keeps https links, known difficulties and valid domains; first entry wins', () => {
    const m = parseJdm(JDM);
    expect(m.get('shop.example')).toEqual({
      url: 'https://shop.example/account/delete',
      difficulty: 'easy',
      byEmail: false,
    });
    expect(m.get('shop2.example')?.difficulty).toBe('easy');
    expect(m.get('forum.example')).toEqual({ url: null, difficulty: 'hard', byEmail: true });
    expect(m.get('bad.example')).toEqual({ url: null, difficulty: 'impossible', byEmail: false });
    expect(m.has('x.example')).toBe(false);
    expect(m.has('not a domain')).toBe(false);
    expect(() => parseJdm({})).toThrow(DatasetParseError);
  });
});

describe('dormant accounts', () => {
  let h: Harness;
  afterEach(async () => h.close());
  it('a dormant account becomes a delete task with the deletion link; deleted clears it', async () => {
    const calls: string[] = [];
    h = await makeHarness(
      {},
      {
        transport: async (req: TransportRequest): Promise<TransportResponse> => {
          calls.push(req.url.toString());
          return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(JDM)) };
        },
      },
    );
    const { c } = await completeSetup(h);
    await h.ctx.providers.update('justdeleteme', { enabled: true }, 'test');
    await h.ctx.datasetSync.sync();
    expect(calls).toEqual(['https://raw.githubusercontent.com/jdm-contrib/jdm/master/_data/sites.json']);

    const id = ((await c.post('/api/v1/accounts', { domain: 'shop.example' })).json() as { id: string }).id;
    const acc = ((await c.get('/api/v1/accounts')).json() as AccountList).accounts.find((a) => a.id === id)!;
    expect(acc.site.deletion).toEqual({
      url: 'https://shop.example/account/delete',
      difficulty: 'easy',
      byEmail: false,
    });

    const dormant = async () =>
      ((await c.get('/api/v1/findings')).json() as FindingList).findings.filter(
        (f) => f.kind === 'acc_dormant' && f.status === 'open',
      );
    expect(await dormant()).toEqual([]);
    await c.req('PATCH', `/api/v1/accounts/${id}`, { status: 'dormant' });
    const f = await dormant();
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      fixUrl: 'https://shop.example/account/delete',
      details: { difficulty: 'easy' },
    });
    await c.req('PATCH', `/api/v1/accounts/${id}`, { status: 'deleted' });
    expect(await dormant()).toEqual([]);
  });
});
