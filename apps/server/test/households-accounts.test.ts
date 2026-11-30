import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account, AccountList, SharedAccount, SharedAccountList } from '@hirz/shared';
import { completeSetup, makeHarness, registerPasskey, type Client, type Harness } from './harness.ts';

/** Shared household accounts (ADR 0019). */

const NOTE = 'router admin password is in the blue folder';
let h: Harness;
let admin: Client;
let adminId: string;

beforeEach(async () => {
  h = await makeHarness();
  ({ c: admin, userId: adminId } = await completeSetup(h));
  await admin.post('/api/v1/household', { name: 'Home' });
});
afterEach(async () => h.close());

async function member(handle: string): Promise<{ c: Client; id: string }> {
  const token = (await admin.post('/api/v1/household/invites', { role: 'member' })).json().token as string;
  const c = h.client();
  const res = await c.post(`/api/v1/invites/${token}/accept`, { displayName: handle, handle, locale: 'en' });
  await registerPasskey(h, c);
  return { c, id: res.json().userId as string };
}
const shared = async (c: Client) =>
  ((await c.get('/api/v1/household/accounts')).json() as SharedAccountList).accounts;
const own = async (c: Client) => ((await c.get('/api/v1/accounts')).json() as AccountList).accounts;
const add = async (body: object) => {
  const res = await admin.post('/api/v1/household/accounts', body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as SharedAccount;
};

describe('shared household accounts', () => {
  it('a household admin adds one for a member; it is the owner’s account; others see it read-only', async () => {
    const sam = await member('sam');
    const ali = await member('ali');
    const a = await add({ domain: 'router.example', label: 'Router', ownerId: sam.id, tier: 'critical' });
    expect(a).toMatchObject({ ownerId: sam.id, ownerName: 'sam', tier: 'critical', reassignable: true });
    const mine = (await own(sam.c)).find((x) => x.id === a.id)!;
    expect(mine.shared).toBe(true);
    expect(mine.hardening).not.toBeNull(); // critical → the owner's checklist and findings apply
    expect((await shared(ali.c)).map((x) => x.id)).toEqual([a.id]);
    expect((await own(ali.c)).some((x) => x.id === a.id)).toBe(false);
    // Members can't add; outsiders can't see.
    expect(
      (await ali.c.post('/api/v1/household/accounts', { domain: 'x.example', ownerId: ali.id })).json().code,
    ).toBe('forbidden');
    await ali.c.req('DELETE', `/api/v1/household/members/${ali.id}`);
    expect((await ali.c.get('/api/v1/household/accounts')).json().code).toBe('not_found');
  });

  it('owners share and unshare their own accounts; notes and identities never reach other members', async () => {
    const sam = await member('sam');
    const ident = (
      await sam.c.post('/api/v1/identities', { type: 'email', value: 'sam.private@example.test' })
    ).json();
    const acc = (
      await sam.c.post('/api/v1/accounts', { domain: 'stream.example', notes: NOTE, identityId: ident.id })
    ).json() as Account;
    expect((await sam.c.patch(`/api/v1/accounts/${acc.id}`, { shared: true })).json().shared).toBe(true);
    const res = await admin.get('/api/v1/household/accounts');
    expect(res.json().accounts.map((x: SharedAccount) => x.id)).toEqual([acc.id]);
    for (const secret of [NOTE, 'sam.private@example.test', ident.id]) expect(res.body).not.toContain(secret);
    expect((await sam.c.req('DELETE', `/api/v1/household/accounts/${acc.id}`)).statusCode).toBe(200);
    expect(await shared(admin)).toEqual([]);
    expect((await own(sam.c)).find((x) => x.id === acc.id)!.shared).toBe(false);
  });

  it('only household members can share; only admins or the owner can unshare', async () => {
    const sam = await member('sam');
    const ali = await member('ali');
    const a = await add({ domain: 'isp.example', ownerId: sam.id });
    expect((await ali.c.req('DELETE', `/api/v1/household/accounts/${a.id}`)).json().code).toBe('forbidden');
    expect((await admin.req('DELETE', `/api/v1/household/accounts/${a.id}`)).statusCode).toBe(200);
    await ali.c.req('DELETE', `/api/v1/household/members/${ali.id}`);
    const solo = (await ali.c.post('/api/v1/accounts', { domain: 'solo.example' })).json() as Account;
    expect((await ali.c.patch(`/api/v1/accounts/${solo.id}`, { shared: true })).json().code).toBe(
      'not_found',
    );
  });

  it('reassigning moves notes (re-encrypted) and drops the old owner’s identity links', async () => {
    const sam = await member('sam');
    const ident = (
      await sam.c.post('/api/v1/identities', { type: 'email', value: 'sam@example.test' })
    ).json();
    const acc = (
      await sam.c.post('/api/v1/accounts', { domain: 'power.example', notes: NOTE, identityId: ident.id })
    ).json() as Account;
    await sam.c.patch(`/api/v1/accounts/${acc.id}`, { shared: true });
    expect(
      (await sam.c.patch(`/api/v1/household/accounts/${acc.id}`, { ownerId: adminId })).json().code,
    ).toBe('forbidden');
    const moved = (await admin.patch(`/api/v1/household/accounts/${acc.id}`, { ownerId: adminId })).json();
    expect(moved.ownerId).toBe(adminId);
    const now = (await own(admin)).find((x) => x.id === acc.id)!;
    expect(now.notes).toBe(NOTE);
    expect(now.identityId).toBeNull();
    expect((await own(sam.c)).some((x) => x.id === acc.id)).toBe(false);
    // Only members of this household can own it.
    expect(
      (await admin.patch(`/api/v1/household/accounts/${acc.id}`, { ownerId: 'usr_nope' })).json().code,
    ).toBe('not_found');
  });

  it('imported accounts can be shared but not reassigned', async () => {
    const sam = await member('sam');
    const a = await add({ domain: 'tv.example', ownerId: sam.id });
    h.ctx.h.sqlite!.client.prepare("UPDATE accounts SET source = 'import' WHERE id = ?").run(a.id);
    expect((await admin.patch(`/api/v1/household/accounts/${a.id}`, { ownerId: adminId })).json().code).toBe(
      'conflict',
    );
  });

  it('leaving the household makes the leaver’s shared accounts personal again', async () => {
    const sam = await member('sam');
    const a = await add({ domain: 'water.example', ownerId: sam.id });
    await sam.c.req('DELETE', `/api/v1/household/members/${sam.id}`);
    expect(await shared(admin)).toEqual([]);
    expect((await own(sam.c)).find((x) => x.id === a.id)!.shared).toBe(false);
  });
});
