import { afterEach, describe, expect, it } from 'vitest';
import type { Account, BlastRadius, FindingList } from '@hirz/shared';
import { blastRadius, unprotectedHubs } from '../src/accounts/blast.ts';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/** Blast-radius graph (ADR 0027). Synthetic accounts and identities. */

const acc = (id: string, domain: string, o: Partial<Account> = {}): Account =>
  ({
    id,
    domain,
    label: domain,
    status: 'active',
    tier: 'normal',
    category: null,
    identityId: null,
    twofaPhoneId: null,
    effectiveMethods: [],
    inVault: false,
    recovery: { emailIdentityId: null, phoneIdentityId: null, codesStored: false, verified: false },
    ...o,
  }) as Account;
const rec = (email: string | null, phone: string | null = null) => ({
  emailIdentityId: email,
  phoneIdentityId: phone,
  codesStored: false,
  verified: false,
});

describe('blast radius (pure)', () => {
  const ids = [
    { id: 'e1', type: 'email' as const, value: 'me@gmail.com', label: null },
    { id: 'e2', type: 'email' as const, value: 'work@example.org', label: 'Work' },
    { id: 'p1', type: 'phone' as const, value: '+966500000000', label: null },
    { id: 'u1', type: 'username' as const, value: 'handle', label: null },
  ];
  it('chains mail provider → address → accounts, carrier → phone, password manager → vault', () => {
    const b = blastRadius(
      [
        acc('g', 'google.com', { tier: 'critical', category: 'email' }),
        acc('bank', 'bank.example', { tier: 'critical', identityId: 'e1', recovery: rec(null, 'p1') }),
        acc('shop', 'shop.example', { identityId: 'e1', inVault: true }),
        acc('news', 'news.example', { recovery: rec('e1') }),
        acc('tel', 'carrier.example', { category: 'carrier' }),
        acc('pm', 'vault.example', { category: 'password_manager' }),
        acc('sms', 'sms.example', { twofaPhoneId: 'p1', effectiveMethods: ['sms'] }),
        acc('old', 'old.example', { identityId: 'e1', status: 'dormant' }),
      ],
      ids,
    );
    const node = (id: string) => b.nodes.find((n) => n.id === id)!;
    expect(b.nodes.some((n) => n.id === 'id:u1')).toBe(false);
    expect(b.nodes.some((n) => n.id === 'acc:old')).toBe(false);
    expect(node('id:e1')).toMatchObject({ reach: 3, criticalReach: 1 });
    // google.com controls me@gmail.com, so everything behind it.
    expect(node('acc:g')).toMatchObject({ reach: 3, criticalReach: 1 });
    // The only carrier controls the phone that recovers the bank; SMS 2FA alone doesn't count.
    expect(node('acc:tel')).toMatchObject({ reach: 1, criticalReach: 1 });
    expect(b.edges.some((e) => e.kind === 'sms_2fa' && e.to === 'acc:sms')).toBe(true);
    expect(node('acc:pm')).toMatchObject({ reach: 1 });
    expect(b.hubs[0]).toMatch(/^(id:e1|acc:g)$/);
    expect(unprotectedHubs(b).map((n) => n.id)).toEqual(['acc:tel']);
  });

  it('ambiguous carriers or password managers draw no edges', () => {
    const b = blastRadius(
      [acc('t1', 'a.example', { category: 'carrier' }), acc('t2', 'b.example', { category: 'carrier' })],
      ids,
    );
    expect(b.edges.filter((e) => e.kind === 'carrier')).toEqual([]);
  });
});

describe('blast radius API and finding', () => {
  let h: Harness;
  afterEach(async () => h.close());
  it('a hub that opens five accounts but is normal tier becomes a finding; marking it critical clears it', async () => {
    h = await makeHarness();
    const { c } = await completeSetup(h);
    const email = (
      await c.post('/api/v1/identities', { type: 'email', value: 'me@fastmail.com' })
    ).json() as {
      id: string;
    };
    const fm = (await c.post('/api/v1/accounts', { domain: 'fastmail.com', tier: 'normal' })).json() as {
      id: string;
    };
    for (const d of ['a.example', 'b.example', 'c.example', 'd.example', 'e.example'])
      expect((await c.post('/api/v1/accounts', { domain: d, identityId: email.id })).statusCode).toBe(200);

    const b = (await c.get('/api/v1/accounts/blast-radius')).json() as BlastRadius;
    expect(b.nodes.find((n) => n.accountId === fm.id)).toMatchObject({ reach: 5, criticalReach: 0 });
    expect(JSON.stringify(b)).toContain('me@fastmail.com'); // the owner sees their own address

    const kinds = async () =>
      ((await c.get('/api/v1/findings')).json() as FindingList).findings
        .filter((f) => f.status === 'open' && f.kind === 'crit_blast_hub')
        .map((f) => f.subject.accountId);
    expect(await kinds()).toEqual([fm.id]);
    expect((await c.req('PATCH', `/api/v1/accounts/${fm.id}`, { tier: 'critical' })).statusCode).toBe(200);
    expect(await kinds()).toEqual([]);
  });
});
