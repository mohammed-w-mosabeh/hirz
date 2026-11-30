import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sqliteSchema } from '@hirz/db';
import type { DerivedEntry, HouseholdState, InviteCreated, MemberSummary } from '@hirz/shared';
import { HouseholdService } from '../src/households/service.ts';
import { tokenHash } from '../src/repos/households.ts';
import { completeSetup, makeHarness, registerPasskey, type Client, type Harness } from './harness.ts';

/** Household (family) mode, ADR 0019. */

const EMAIL = 'kid.private@example.test';
const INVITE_EMAIL = 'invitee.marker@example.test';
const WRAP = { kind: 'passphrase', credentialId: null, salt: 'A'.repeat(22), wrapped: 'B'.repeat(80) };
const REUSE = 'R'.repeat(16);
const entry = (over: Partial<DerivedEntry> = {}): DerivedEntry => ({
  domain: 'example.com',
  usernameBidx: 'u'.repeat(16),
  strength: 4,
  crackBucket: 'centuries',
  lengthBucket: '16to19',
  pwnedCount: 0,
  reuseGroup: null,
  urlInsecure: false,
  hasTotp: false,
  hasPasskey: false,
  pwModifiedAt: null,
  ...over,
});

let h: Harness;
let admin: Client;
let adminId: string;
let mails: { to: string; subject: string; text: string }[];

beforeEach(async () => {
  mails = [];
  h = await makeHarness(
    { HIRZ_SMTP_HOST: 'smtp.example', HIRZ_SMTP_FROM: 'hirz@example.test' },
    { mailer: { send: async (m) => void mails.push(m) } },
  );
  ({ c: admin, userId: adminId } = await completeSetup(h));
});
afterEach(async () => h.close());

const del = (c: Client, url: string) => c.req('DELETE', url);
const state = async (c: Client) => (await c.get('/api/v1/household')).json() as HouseholdState;
const create = async (name = 'Our home') => {
  const res = await admin.post('/api/v1/household', { name });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as HouseholdState).household!;
};
const invite = async (role = 'member', extra: object = {}, by = admin) => {
  const res = await by.post('/api/v1/household/invites', { role, ...extra });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as InviteCreated;
};
/** Accept as a brand-new user and register a passkey; returns the member's client and id. */
const join = async (token: string, handle: string, extra: object = {}) => {
  const c = h.client();
  const res = await c.post(`/api/v1/invites/${token}/accept`, {
    displayName: handle,
    handle,
    locale: 'en',
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(200);
  await registerPasskey(h, c);
  return { c, id: res.json().userId as string };
};
function dumpDb(): string {
  const client = h.ctx.h.sqlite!.client;
  return Object.values(sqliteSchema)
    .map((t) => (t as unknown as Record<symbol, string>)[Symbol.for('drizzle:Name')])
    .filter(Boolean)
    .map((name) => JSON.stringify(client.prepare(`SELECT * FROM "${name}"`).all()))
    .join('\n');
}

describe('households', () => {
  it('only the instance admin creates a household, once', async () => {
    expect((await state(admin)).canCreate).toBe(true);
    const hh = await create();
    expect(hh.myRole).toBe('admin');
    expect((await admin.post('/api/v1/household', { name: 'Again' })).json().code).toBe(
      'already_in_household',
    );
    const { c } = await join((await invite()).token, 'sam');
    expect((await state(c)).canCreate).toBe(false);
    expect((await c.post('/api/v1/household', { name: 'Mine' })).json().code).toBe('forbidden');
  });

  it('invites: link shown once, only the token hash is stored, single use, expiry', async () => {
    await create();
    const inv = await invite('member', { nameHint: 'Sam' });
    expect(inv.url).toBe(`http://localhost:8080/join/${inv.token}`);
    expect(dumpDb()).not.toContain(inv.token);
    expect(dumpDb()).toContain(tokenHash(inv.token));

    const anon = h.client();
    const preview = (await anon.get(`/api/v1/invites/${inv.token}`)).json();
    expect(preview).toEqual({
      householdName: 'Our home',
      role: 'member',
      invitedBy: 'Admin',
      nameHint: 'Sam',
    });
    expect((await anon.get(`/api/v1/invites/${'x'.repeat(43)}`)).json().code).toBe('not_found');
    expect((await anon.get('/api/v1/invites/short')).json().code).toBe('not_found');

    await join(inv.token, 'sam');
    expect((await h.client().get(`/api/v1/invites/${inv.token}`)).json().code).toBe('not_found');
    const again = await h.client().post(`/api/v1/invites/${inv.token}/accept`, {
      displayName: 'X',
      handle: 'xavier',
      locale: 'en',
    });
    expect(again.json().code).toBe('not_found');

    const old = await invite();
    h.ctx.h
      .sqlite!.client.prepare('UPDATE invites SET expires_at = ? WHERE token_hash = ?')
      .run(1, tokenHash(old.token));
    expect((await h.client().get(`/api/v1/invites/${old.token}`)).json().code).toBe('not_found');
    expect(await h.ctx.households.deleteExpiredInvites(Date.now())).toBe(1);
  });

  it('creating invites needs re-auth and household admin; revoking works', async () => {
    await create();
    const { c: member } = await join((await invite()).token, 'sam');
    expect((await member.post('/api/v1/household/invites', { role: 'member' })).json().code).toBe(
      'forbidden',
    );
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = NULL').run();
    expect((await admin.post('/api/v1/household/invites', { role: 'member' })).json().code).toBe(
      'reauth_required',
    );
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = ?').run(Date.now());
    const inv = await invite();
    expect((await state(admin)).household!.invites.map((i) => i.id)).toEqual([inv.invite.id]);
    expect((await del(admin, `/api/v1/household/invites/${inv.invite.id}`)).statusCode).toBe(200);
    expect((await h.client().get(`/api/v1/invites/${inv.token}`)).json().code).toBe('not_found');
  });

  it('emails the invite when SMTP + the email provider are on; the address is stored encrypted', async () => {
    await create();
    const off = await invite('member', { email: INVITE_EMAIL });
    expect(off.invite.emailed).toBe(false); // provider still off
    await h.ctx.providers.update('email', { enabled: true }, 'test');
    const on = await invite('member', { email: INVITE_EMAIL });
    expect(on.invite.emailed).toBe(true);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe(INVITE_EMAIL);
    expect(mails[0]!.text).toContain(on.url);
    expect(mails[0]!.subject).toContain('Our home');
    expect(dumpDb()).not.toContain(INVITE_EMAIL);
    await join(on.token, 'sam');
    const row = await h.ctx.households.invite(on.invite.id);
    expect(row!.emailEnc).toBeNull(); // dropped on acceptance
  });

  it('new invitee: user + membership + session; an abandoned acceptance can be redone', async () => {
    await create();
    const inv = await invite('member');
    const first = h.client();
    const r1 = await first.post(`/api/v1/invites/${inv.token}/accept`, {
      displayName: 'Sam',
      handle: 'sam',
      locale: 'ar',
    });
    expect(r1.json()).toMatchObject({ needsCredential: true });
    const abandoned = r1.json().userId as string;
    expect((await h.ctx.users.byId(abandoned))!.role).toBe('user');
    // Never registered a credential: the same link works again and replaces that user.
    const second = h.client();
    const r2 = await second.post(`/api/v1/invites/${inv.token}/accept`, {
      displayName: 'Sam',
      handle: 'sam',
      locale: 'ar',
    });
    expect(r2.statusCode, r2.body).toBe(200);
    expect(await h.ctx.users.byId(abandoned)).toBeUndefined();
    await registerPasskey(h, second);
    expect((await h.client().get(`/api/v1/invites/${inv.token}`)).json().code).toBe('not_found');
    expect((await state(second)).household!.myRole).toBe('member');
    // Missing fields and taken usernames are refused.
    const inv2 = await invite();
    expect((await h.client().post(`/api/v1/invites/${inv2.token}/accept`, {})).json().code).toBe(
      'validation',
    );
    const taken = await h
      .client()
      .post(`/api/v1/invites/${inv2.token}/accept`, { displayName: 'A', handle: 'admin', locale: 'en' });
    expect(taken.json().code).toBe('conflict');
  });

  it('dependents must acknowledge the disclosure', async () => {
    await create();
    const inv = await invite('dependent');
    const c = h.client();
    const body = { displayName: 'Kid', handle: 'kid', locale: 'en' };
    expect((await c.post(`/api/v1/invites/${inv.token}/accept`, body)).json().code).toBe('validation');
    expect(
      (await c.post(`/api/v1/invites/${inv.token}/accept`, { ...body, acknowledgeDependent: true }))
        .statusCode,
    ).toBe(200);
  });

  it('an existing signed-in user can join; not twice', async () => {
    const hh = await create();
    const { c, id } = await join((await invite()).token, 'sam');
    expect((await c.post(`/api/v1/invites/${(await invite()).token}/accept`, {})).json().code).toBe(
      'already_in_household',
    );
    await del(c, `/api/v1/household/members/${id}`);
    const res = await c.post(`/api/v1/invites/${(await invite()).token}/accept`, {});
    expect(res.json()).toMatchObject({ userId: id, householdId: hh.id, needsCredential: false });
  });
});

describe('what admins see (ADR 0019)', () => {
  async function memberWithData(role: 'member' | 'dependent') {
    await create();
    const m = await join(
      (await invite(role)).token,
      'kid',
      role === 'dependent' ? { acknowledgeDependent: true } : {},
    );
    await m.c.post('/api/v1/identities', { type: 'email', value: EMAIL });
    await m.c.post('/api/v1/me/client-secret/wraps', WRAP);
    const res = await m.c.post('/api/v1/imports', {
      sourceType: 'chromium',
      via: 'web',
      skipped: 0,
      entries: [
        entry({ domain: 'a.example', reuseGroup: REUSE }),
        entry({ domain: 'b.example', reuseGroup: REUSE, usernameBidx: 'v'.repeat(16) }),
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    return m;
  }

  it('members: score, counts and task kinds only — no details, identifiers or tags', async () => {
    const m = await memberWithData('member');
    const res = await admin.get(`/api/v1/household/members/${m.id}/summary`);
    expect(res.statusCode, res.body).toBe(200);
    const s = res.json() as MemberSummary;
    expect(s.detailed).toBe(false);
    expect(s.findings).toBeNull();
    expect(s.week).toBeNull();
    expect(s.counts.find((c) => c.kind === 'pw_reused')?.count).toBe(2);
    expect(s.member.score).not.toBeNull();
    for (const secret of [EMAIL, REUSE, 'a.example', 'b.example']) expect(res.body).not.toContain(secret);
    const audit = h.ctx.h
      .sqlite!.client.prepare("SELECT * FROM audit_log WHERE action = 'household.summary_viewed'")
      .all();
    expect(audit).toHaveLength(1);
  });

  it('dependents (and members who share): details, but still no identifiers or reuse tags', async () => {
    const m = await memberWithData('dependent');
    const res = await admin.get(`/api/v1/household/members/${m.id}/summary`);
    const s = res.json() as MemberSummary;
    expect(s.detailed).toBe(true);
    expect(s.findings!.some((f) => f.subject.domain === 'a.example')).toBe(true);
    for (const secret of [EMAIL, REUSE]) expect(res.body).not.toContain(secret);
  });

  it('share details is the member’s choice and is audited', async () => {
    const m = await memberWithData('member');
    expect((await m.c.put('/api/v1/household/me/share', { shareDetails: true })).statusCode).toBe(200);
    const s = (await admin.get(`/api/v1/household/members/${m.id}/summary`)).json() as MemberSummary;
    expect(s.detailed).toBe(true);
    expect(s.findings).not.toBeNull();
  });

  it('members never see other members’ summaries or scores; outsiders see nothing', async () => {
    const m = await memberWithData('member');
    const other = await join((await invite()).token, 'sam');
    expect((await other.c.get(`/api/v1/household/members/${m.id}/summary`)).json().code).toBe('forbidden');
    const view = (await state(other.c)).household!;
    expect(view.members.find((x) => x.userId === m.id)!.score).toBeNull();
    expect(view.invites).toEqual([]);
    // A user outside the household (left it) can't reach members by id.
    await del(other.c, `/api/v1/household/members/${other.id}`);
    expect((await other.c.get(`/api/v1/household/members/${m.id}/summary`)).json().code).toBe('not_found');
  });
});

describe('roles and lifecycle', () => {
  it('the last admin can’t leave, be demoted or delete their account while others remain', async () => {
    await create();
    const m = await join((await invite()).token, 'sam');
    expect((await admin.patch(`/api/v1/household/members/${adminId}`, { role: 'member' })).json().code).toBe(
      'household_last_admin',
    );
    expect((await del(admin, `/api/v1/household/members/${adminId}`)).json().code).toBe(
      'household_last_admin',
    );
    expect((await admin.post('/api/v1/me/delete-data', { confirm: 'admin' })).json().code).toBe(
      'household_last_admin',
    );
    // Promote someone else first, then leaving works.
    expect((await admin.patch(`/api/v1/household/members/${m.id}`, { role: 'admin' })).statusCode).toBe(200);
    expect((await del(admin, `/api/v1/household/members/${adminId}`)).statusCode).toBe(200);
    expect((await state(m.c)).household!.members.map((x) => x.userId)).toEqual([m.id]);
  });

  it('members can’t change roles; admins remove members; the last one out deletes the household', async () => {
    const hh = await create();
    const m = await join((await invite()).token, 'sam');
    expect((await m.c.patch(`/api/v1/household/members/${adminId}`, { role: 'member' })).json().code).toBe(
      'forbidden',
    );
    expect((await del(m.c, `/api/v1/household/members/${adminId}`)).json().code).toBe('forbidden');
    expect((await del(admin, `/api/v1/household/members/${m.id}`)).statusCode).toBe(200);
    expect((await state(m.c)).household).toBeNull();
    expect((await del(admin, '/api/v1/household')).statusCode).toBe(200);
    expect(await h.ctx.households.byId(hh.id)).toBeUndefined();
  });

  it('deleting an account leaves the household; the export only has your own membership', async () => {
    await create();
    const m = await join((await invite()).token, 'sam');
    const exp = (await m.c.get('/api/v1/me/export')).json();
    expect(exp.household).toMatchObject({ name: 'Our home', role: 'member' });
    expect(JSON.stringify(exp)).not.toContain(adminId);
    expect((await m.c.req('DELETE', '/api/v1/me', { confirm: 'sam' })).statusCode).toBe(204);
    expect((await state(admin)).household!.members.map((x) => x.userId)).toEqual([adminId]);
  });
});

describe('household score', () => {
  it('is the mean of scored members, with coverage', () => {
    expect(HouseholdService.aggregate([80, 60, null])).toEqual({ total: 70, coverage: 67 });
    expect(HouseholdService.aggregate([null])).toEqual({ total: null, coverage: 0 });
    expect(HouseholdService.aggregate([])).toEqual({ total: null, coverage: 0 });
  });

  it('nightly snapshot per household', async () => {
    const hh = await create();
    await h.ctx.householdService.handlers['household-score-snapshot']!({} as never);
    const rows = h.ctx.h
      .sqlite!.client.prepare("SELECT * FROM score_snapshots WHERE owner_type = 'household' AND owner_id = ?")
      .all(hh.id);
    expect(rows).toHaveLength(1);
  });
});
