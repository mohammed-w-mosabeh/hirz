import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  householdBoxKeyPair,
  householdReuseKey,
  newHrk,
  openHrk,
  randomBytes,
  reuseTag,
  sealHrk,
  toBase64Url,
  type BoxKeyPair,
} from '@hirz/crypto';
import type { DerivedEntry, FindingList, HouseholdState, MemberSummary } from '@hirz/shared';
import { completeSetup, makeHarness, registerPasskey, type Client, type Harness } from './harness.ts';

/** HRK distribution and cross-member reuse (ADR 0019). The test plays the clients' crypto side. */

const WRAP = { kind: 'passphrase', credentialId: null, salt: 'A'.repeat(22), wrapped: 'B'.repeat(80) };
const SHARED_PW = 'correct horse battery staple';

interface Person {
  c: Client;
  id: string;
  kp: BoxKeyPair;
  pk: string;
}

let h: Harness;
let admin: Person;
let hrk: Uint8Array;

beforeEach(async () => {
  h = await makeHarness();
  const s = await completeSetup(h);
  const kp = await householdBoxKeyPair(await randomBytes(32));
  admin = { c: s.c, id: s.userId, kp, pk: toBase64Url(kp.publicKey) };
  await admin.c.post('/api/v1/household', { name: 'Home' });
  hrk = await newHrk();
});
afterEach(async () => h.close());

const state = async (c: Client) => ((await c.get('/api/v1/household')).json() as HouseholdState).household!;
const putKey = (p: Person) => p.c.put('/api/v1/household/me/box-key', { publicKey: p.pk });
const putHrk = async (by: Person, to: Person, key = hrk) =>
  by.c.put(`/api/v1/household/members/${to.id}/hrk`, { sealed: await sealHrk(key, to.pk), forKey: to.pk });

async function member(handle: string, role = 'member'): Promise<Person> {
  const token = (await admin.c.post('/api/v1/household/invites', { role })).json().token as string;
  const c = h.client();
  const res = await c.post(`/api/v1/invites/${token}/accept`, {
    displayName: handle,
    handle,
    locale: 'en',
    acknowledgeDependent: true,
  });
  await registerPasskey(h, c);
  const kp = await householdBoxKeyPair(await randomBytes(32));
  return { c, id: res.json().userId as string, kp, pk: toBase64Url(kp.publicKey) };
}

const entry = (over: Partial<DerivedEntry>): DerivedEntry => ({
  domain: 'example.com',
  usernameBidx: 'u'.repeat(16),
  strength: 4,
  crackBucket: 'centuries',
  lengthBucket: '16to19',
  pwnedCount: 0,
  reuseGroup: 'p'.repeat(16),
  urlInsecure: false,
  hasTotp: false,
  hasPasskey: false,
  pwModifiedAt: null,
  ...over,
});
async function importWith(p: Person, entries: DerivedEntry[]) {
  await p.c.post('/api/v1/me/client-secret/wraps', WRAP);
  const res = await p.c.post('/api/v1/imports', { sourceType: 'chromium', via: 'web', skipped: 0, entries });
  expect(res.statusCode, res.body).toBe(200);
}
const tag = async (pw: string, key = hrk) => reuseTag(await householdReuseKey(key), pw);
const householdFindings = async (p: Person) =>
  ((await p.c.get('/api/v1/findings')).json() as FindingList).findings.filter(
    (f) => f.kind === 'pw_household_reused' && f.status === 'open',
  );
const tagsInDb = (userId: string) =>
  h.ctx.h
    .sqlite!.client.prepare(
      'SELECT household_reuse_tag AS t FROM vault_entries WHERE user_id = ? AND household_reuse_tag IS NOT NULL',
    )
    .all(userId);

describe('HRK distribution', () => {
  it('first key: an admin seals it to themselves; then hands it on; the member opens it', async () => {
    const m = await member('sam');
    await putKey(admin);
    await putKey(m);
    // Not yourself first → refused; a non-admin can't seal at all.
    expect((await putHrk(admin, m)).json().code).toBe('conflict');
    expect((await putHrk(m, m)).json().code).toBe('forbidden');
    expect((await putHrk(admin, admin)).statusCode).toBe(200);
    expect((await putHrk(admin, m)).statusCode).toBe(200);
    const mine = await state(m.c);
    expect(await openHrk(mine.mySealedHrk!, m.kp)).toEqual(hrk);
    expect(mine.members.every((x) => x.hasHrk)).toBe(true);
    // Seals are stored exactly as sent; the server never had the HRK in clear.
    expect(
      JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM household_members').all()),
    ).not.toContain(toBase64Url(hrk));
  });

  it('a stale key, a non-holding admin and a second "first key" are refused', async () => {
    const m = await member('sam');
    const a2 = await member('ali', 'admin');
    await putKey(admin);
    await putKey(m);
    await putKey(a2);
    await putHrk(admin, admin);
    expect(
      (
        await a2.c.put(`/api/v1/household/members/${a2.id}/hrk`, {
          sealed: await sealHrk(hrk, a2.pk),
          forKey: a2.pk,
        })
      ).json().code,
    ).toBe('conflict');
    const other = toBase64Url((await householdBoxKeyPair(await randomBytes(32))).publicKey);
    const stale = await admin.c.put(`/api/v1/household/members/${m.id}/hrk`, {
      sealed: await sealHrk(hrk, other),
      forKey: other,
    });
    expect(stale.json().code).toBe('conflict');
    expect((await putHrk(admin, admin)).json().code).toBe('conflict'); // already holding
  });

  it('a new public key drops the old wrap; losing the only holder drops every household tag', async () => {
    const m = await member('sam');
    await putKey(admin);
    await putKey(m);
    await putHrk(admin, admin);
    await putHrk(admin, m);
    await importWith(m, [entry({ householdReuseTag: await tag(SHARED_PW) })]);
    expect(tagsInDb(m.id)).toHaveLength(1);
    // The member's CS changed (reset): new key, wrap gone, but the admin still holds the HRK.
    const kp = await householdBoxKeyPair(await randomBytes(32));
    m.kp = kp;
    m.pk = toBase64Url(kp.publicKey);
    await putKey(m);
    expect((await state(m.c)).mySealedHrk).toBeNull();
    expect(tagsInDb(m.id)).toHaveLength(1);
    // The admin's key changes too: nobody can open the HRK, so its tags can never match again.
    admin.pk = toBase64Url((await householdBoxKeyPair(await randomBytes(32))).publicKey);
    await putKey(admin);
    expect(tagsInDb(m.id)).toHaveLength(0);
  });

  it('imports keep household tags only from members who hold the HRK', async () => {
    const m = await member('sam');
    await importWith(m, [entry({ householdReuseTag: await tag(SHARED_PW) })]);
    expect(tagsInDb(m.id)).toHaveLength(0);
  });
});

describe('cross-member reuse', () => {
  async function twoHolders() {
    const m = await member('sam');
    await putKey(admin);
    await putKey(m);
    await putHrk(admin, admin);
    await putHrk(admin, m);
    return m;
  }

  it('the same password in two members’ vaults is a finding for each, without naming the other', async () => {
    const m = await twoHolders();
    await importWith(admin, [entry({ domain: 'bank.example', householdReuseTag: await tag(SHARED_PW) })]);
    await importWith(m, [
      entry({ domain: 'shop.example', householdReuseTag: await tag(SHARED_PW) }),
      entry({
        domain: 'other.example',
        usernameBidx: 'v'.repeat(16),
        reuseGroup: 'q'.repeat(16),
        householdReuseTag: await tag('unique one'),
      }),
    ]);
    const mine = await householdFindings(m);
    expect(mine.map((f) => [f.subject.domain, f.details])).toEqual([['shop.example', { members: 1 }]]);
    const theirs = await householdFindings(admin);
    expect(theirs.map((f) => f.subject.domain)).toEqual(['bank.example']);
    const body = JSON.stringify(mine);
    for (const leak of ['bank.example', admin.id, 'Admin', await tag(SHARED_PW)])
      expect(body).not.toContain(leak);
    // Admin summaries count it, without the tag.
    const s = (await admin.c.get(`/api/v1/household/members/${m.id}/summary`)).json() as MemberSummary;
    expect(s.counts.find((c) => c.kind === 'pw_household_reused')?.count).toBe(1);
  });

  it('leaving clears the leaver’s tags, ends the finding and recommends rotation', async () => {
    const m = await twoHolders();
    await importWith(admin, [entry({ householdReuseTag: await tag(SHARED_PW) })]);
    await importWith(m, [entry({ householdReuseTag: await tag(SHARED_PW) })]);
    expect(await householdFindings(admin)).toHaveLength(1);
    await m.c.req('DELETE', `/api/v1/household/members/${m.id}`);
    expect(tagsInDb(m.id)).toHaveLength(0);
    expect(await householdFindings(admin)).toHaveLength(0);
    expect((await state(admin.c)).hrkRotationRecommended).toBe(true);
  });

  it('rotation (re-auth) clears every wrap and tag; a fresh HRK can be created', async () => {
    const m = await twoHolders();
    await importWith(m, [entry({ householdReuseTag: await tag(SHARED_PW) })]);
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = NULL').run();
    expect((await admin.c.post('/api/v1/household/hrk/rotate')).json().code).toBe('reauth_required');
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = ?').run(Date.now());
    expect((await m.c.post('/api/v1/household/hrk/rotate')).json().code).toBe('forbidden');
    const after = (await admin.c.post('/api/v1/household/hrk/rotate')).json()
      .household as HouseholdState['household'];
    expect(after!.members.every((x) => !x.hasHrk)).toBe(true);
    expect(after!.hrkRotationRecommended).toBe(false);
    expect(tagsInDb(m.id)).toHaveLength(0);
    expect((await putHrk(admin, admin, await newHrk())).statusCode).toBe(200);
  });

  it('the re-import hint counts entries made before holding the HRK', async () => {
    const m = await member('sam');
    await importWith(m, [entry({})]);
    await putKey(admin);
    await putKey(m);
    await putHrk(admin, admin);
    await putHrk(admin, m);
    expect((await state(m.c)).myUntaggedEntries).toBe(1);
  });
});
