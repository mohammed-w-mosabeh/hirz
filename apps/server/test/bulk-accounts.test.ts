import { afterEach, describe, expect, it } from 'vitest';
import type { AccountList } from '@hirz/shared';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/** Bulk add from a browser-history import (ADR 0029). Domains only. */

describe('POST /api/v1/accounts/bulk', () => {
  let h: Harness;
  afterEach(async () => h.close());
  it('adds new domains with suggested tiers, skips existing ones, checks the identity', async () => {
    h = await makeHarness();
    const { c } = await completeSetup(h);
    await c.post('/api/v1/accounts', { domain: 'shop.example' });
    const email = (
      (await c.post('/api/v1/identities', { type: 'email', value: 'me@example.test' })).json() as {
        id: string;
      }
    ).id;

    const res = await c.post('/api/v1/accounts/bulk', {
      domains: ['shop.example', 'forum.example', 'FORUM.example', 'paypal.com'],
      identityId: email,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ added: 2, skipped: 2 });

    const list = ((await c.get('/api/v1/accounts')).json() as AccountList).accounts;
    expect(list.map((a) => a.domain).sort()).toEqual(['forum.example', 'paypal.com', 'shop.example']);
    const forum = list.find((a) => a.domain === 'forum.example')!;
    expect(forum).toMatchObject({ identityId: email, source: 'manual', status: 'active' });

    expect(
      (await c.post('/api/v1/accounts/bulk', { domains: ['x.example'], identityId: 'nope' })).statusCode,
    ).toBe(400);
    expect((await c.post('/api/v1/accounts/bulk', { domains: ['not a domain'] })).statusCode).toBe(400);
    expect((await c.post('/api/v1/accounts/bulk', { domains: [] })).statusCode).toBe(400);
    expect(
      (await c.post('/api/v1/accounts/bulk', { domains: ['x.example'], history: ['https://x.example/'] }))
        .statusCode,
    ).toBe(400);
    const audit = (await c.get('/api/v1/admin/audit')).json().entries as { action: string }[];
    expect(audit.filter((e) => e.action === 'account.bulk_add')).toHaveLength(1);
  });
});
