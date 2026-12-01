import { afterEach, describe, expect, it } from 'vitest';
import type { Account, Compartments, FindingList } from '@hirz/shared';
import { compartments } from '../src/accounts/compartments.ts';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/** Email compartmentalization (ADR 0028). Synthetic accounts and identities. */

const acc = (id: string, o: Partial<Account> = {}): Account =>
  ({
    id,
    domain: `${id}.example`,
    label: id,
    status: 'active',
    tier: 'normal',
    identityId: null,
    ...o,
  }) as Account;
const many = (n: number, identityId: string, prefix: string) =>
  Array.from({ length: n }, (_, i) => acc(`${prefix}${i}`, { identityId }));

describe('compartments (pure)', () => {
  const emails = [
    { id: 'main', label: 'Main' },
    { id: 'vault', label: null },
    { id: 'empty', label: null },
  ];
  it('counts per address, scores isolation, flags sharing and alias candidates', () => {
    const c = compartments(
      [
        acc('bank', { tier: 'critical', identityId: 'main' }),
        acc('mail', { tier: 'critical', identityId: 'vault' }),
        acc('work', { tier: 'high', identityId: 'vault' }),
        acc('orphan', { tier: 'critical' }), // no recorded email: not scored
        acc('gone', { identityId: 'vault', status: 'deleted' }),
        acc('old', { identityId: 'vault', status: 'dormant' }),
        ...many(10, 'main', 'shop'),
      ],
      emails,
    );
    expect(c.emails).toEqual([
      { identityId: 'main', critical: 1, high: 0, normal: 10 },
      { identityId: 'vault', critical: 1, high: 1, normal: 0 },
    ]);
    expect(c.score).toBe(50);
    expect(c.sharedWithCritical).toEqual(['main']);
    expect(c.aliasCandidates).toEqual(['main']);
  });
  it('below the thresholds: nothing flagged; no critical accounts: no score', () => {
    const c = compartments(
      [acc('bank', { tier: 'critical', identityId: 'main' }), ...many(2, 'main', 's')],
      emails,
    );
    expect(c.sharedWithCritical).toEqual([]);
    expect(c.aliasCandidates).toEqual([]);
    expect(c.score).toBe(0);
    expect(compartments(many(3, 'main', 's'), emails).score).toBeNull();
  });
});

describe('compartments API and finding', () => {
  let h: Harness;
  afterEach(async () => h.close());
  it('a critical account sharing its address raises a finding without the address; moving it clears it', async () => {
    h = await makeHarness();
    const { c } = await completeSetup(h);
    const post = async (body: object) =>
      ((await c.post('/api/v1/identities', body)).json() as { id: string }).id;
    const main = await post({ type: 'email', value: 'me@example.test', label: 'Main' });
    const priv = await post({ type: 'email', value: 'secret@example.test' });
    const bank = (
      (
        await c.post('/api/v1/accounts', { domain: 'bank.example', tier: 'critical', identityId: main })
      ).json() as {
        id: string;
      }
    ).id;
    for (const d of ['a.example', 'b.example', 'c.example'])
      expect((await c.post('/api/v1/accounts', { domain: d, identityId: main })).statusCode).toBe(200);

    const comp = (await c.get('/api/v1/identities/compartments')).json() as Compartments;
    expect(comp).toMatchObject({ score: 0, sharedWithCritical: [main] });

    const open = async () =>
      ((await c.get('/api/v1/findings')).json() as FindingList).findings.filter(
        (f) => f.status === 'open' && f.kind === 'id_critical_email_shared',
      );
    const f = await open();
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      tier: 'critical',
      subject: { type: 'identity', id: main, label: 'Main' },
      details: { count: 3 },
    });
    expect(JSON.stringify(f)).not.toContain('me@example.test');

    expect((await c.req('PATCH', `/api/v1/accounts/${bank}`, { identityId: priv })).statusCode).toBe(200);
    expect(await open()).toEqual([]);
    expect(((await c.get('/api/v1/identities/compartments')).json() as Compartments).score).toBe(100);
  });
});
