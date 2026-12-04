import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LegacyState } from '@hirz/shared';
import { exportUser } from '../src/data/export.ts';
import { legacyKitEmail } from '../src/legacy/kit.ts';
import { LEGACY_GAP_MS } from '../src/legacy/service.ts';
import type { Mailer } from '../src/notify/service.ts';
import type { TransportRequest } from '../src/egress/transport.ts';
import { addUser, completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Digital legacy / dead man's switch (ADR 0039). Fake mailer and notification transport only. */

const DAY = 86_400_000;
const CONTACT = 'trusted.friend@example-mail.test';

describe('legacy', () => {
  let h: Harness;
  let c: Client;
  let userId: string;
  let mails: Parameters<Mailer['send']>[0][];
  let pushes: TransportRequest[];

  beforeEach(async () => {
    mails = [];
    pushes = [];
    h = await makeHarness(
      { HIRZ_SMTP_HOST: 'smtp.example', HIRZ_SMTP_FROM: 'hirz@example.test' },
      {
        transport: async (req) => {
          pushes.push(req);
          return { status: 200, headers: {}, body: Buffer.from('{}') };
        },
        mailer: { send: async (m) => void mails.push(m) },
      },
    );
    ({ c, userId } = await completeSetup(h));
  });
  afterEach(async () => h.close());

  const enable = (id: string) => h.ctx.providers.update(id, { enabled: true }, 'test');
  const state = async (cl = c) => (await cl.get('/api/v1/legacy')).json() as LegacyState;
  const codeFrom = (text: string) => /([A-Z2-9]{4}-[A-Z2-9]{4})/.exec(text)![1]!;
  const addChannel = async () => {
    await enable('ntfy');
    const res = await c.post('/api/v1/notifications/channels', {
      name: 'Phone',
      config: { type: 'ntfy', server: 'https://ntfy.example', topic: 'hirz_topic_1' },
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const addVerifiedContact = async () => {
    const res = await c.post('/api/v1/legacy/contacts', { name: 'Sam', email: CONTACT, locale: 'en' });
    expect(res.statusCode, res.body).toBe(200);
    const id = (res.json() as LegacyState).contacts[0]!.id;
    const code = codeFrom(mails.at(-1)!.text);
    expect((await c.post(`/api/v1/legacy/contacts/${id}/verify`, { code })).json().verified).toBe(true);
    return id;
  };
  /** Pretend the owner was last seen `days` ago (after all their API calls: each one counts as activity). */
  const lastSeen = (days: number, now = Date.now()) =>
    h.ctx.users.update(userId, { lastActiveAt: now - days * DAY });

  it('lists what blocks turning it on, and refuses until each is cleared', async () => {
    let s = await state();
    expect(s.enabled).toBe(false);
    expect(s.inactivityDays).toBe(90);
    expect(s.blockers).toEqual(['email_provider', 'no_verified_contact', 'no_channel']);
    expect((await c.put('/api/v1/legacy', { enabled: true })).json().code).toBe('conflict');
    await enable('email');
    await addVerifiedContact();
    expect((await state()).blockers).toEqual(['no_channel']);
    await addChannel();
    s = (await c.put('/api/v1/legacy', { enabled: true, inactivityDays: 60, note: 'Love you all.' })).json();
    expect(s).toMatchObject({ enabled: true, inactivityDays: 60, note: 'Love you all.', blockers: [] });
    expect(s.warnAt.map((w) => w.days)).toEqual([14, 7, 1]);
    expect((await c.put('/api/v1/legacy', { inactivityDays: 10 })).json().code).toBe('validation');
  });

  it('without SMTP it says so; in demo mode it is off', async () => {
    const bare = await makeHarness();
    const { c: bc } = await completeSetup(bare);
    expect((await state(bc)).blockers).toContain('smtp');
    await bare.close();
  });

  it('verifies a contact by a code read back to the owner; the address is stored encrypted', async () => {
    await enable('email');
    const res = await c.post('/api/v1/legacy/contacts', { name: 'Sam', email: CONTACT, locale: 'ar' });
    const s = res.json() as LegacyState & { emailed: boolean };
    expect(s.emailed).toBe(true);
    expect(s.contacts[0]).toMatchObject({
      name: 'Sam',
      email: CONTACT,
      locale: 'ar',
      verifiedAt: null,
      codePending: true,
    });
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe(CONTACT);
    expect(mails[0]!.subject).toContain('Hirz'); // Arabic subject, product name kept
    expect(mails[0]!.text).toMatch(/[؀-ۿ]/);
    const code = codeFrom(mails[0]!.text);
    const id = s.contacts[0]!.id;

    const row = h.ctx.h.sqlite!.client.prepare('SELECT * FROM legacy_contacts').get() as Record<
      string,
      unknown
    >;
    expect(JSON.stringify(row)).not.toContain(CONTACT);
    expect(JSON.stringify(row)).not.toContain(code.replace('-', ''));

    expect(
      (await c.post(`/api/v1/legacy/contacts/${id}/verify`, { code: 'AAAA-BBBB' })).json().verified,
    ).toBe(false);
    // Case and the dash don't matter.
    const ok = (
      await c.post(`/api/v1/legacy/contacts/${id}/verify`, { code: code.toLowerCase().replace('-', '') })
    ).json();
    expect(ok.verified).toBe(true);
    expect(ok.contacts[0].verifiedAt).toBeTypeOf('number');

    // Another user can't touch it.
    const { c: other } = await addUser(h);
    expect((await other.req('DELETE', `/api/v1/legacy/contacts/${id}`)).json().code).toBe('not_found');
    expect((await state(other)).contacts).toEqual([]);
  });

  it('a code dies after 5 wrong attempts; a new code works', async () => {
    await enable('email');
    const s = (await c.post('/api/v1/legacy/contacts', { name: 'Sam', email: CONTACT, locale: 'en' })).json();
    const id = s.contacts[0].id as string;
    for (let i = 0; i < 5; i++)
      expect(
        (await c.post(`/api/v1/legacy/contacts/${id}/verify`, { code: 'WRONG-ONE' })).json().verified,
      ).toBe(false);
    const right = codeFrom(mails.at(-1)!.text);
    expect((await c.post(`/api/v1/legacy/contacts/${id}/verify`, { code: right })).json().code).toBe(
      'challenge_expired',
    );
    await c.post(`/api/v1/legacy/contacts/${id}/code`);
    expect(mails).toHaveLength(2);
    expect(
      (await c.post(`/api/v1/legacy/contacts/${id}/verify`, { code: codeFrom(mails[1]!.text) })).json()
        .verified,
    ).toBe(true);
  });

  it('every change needs a recent re-auth', async () => {
    const { c: stale, userId: sid } = await addUser(h, 'stale');
    h.ctx.h.sqlite!.client.prepare('UPDATE sessions SET reauth_at = NULL WHERE user_id = ?').run(sid);
    expect((await stale.get('/api/v1/legacy')).statusCode).toBe(200);
    expect((await stale.put('/api/v1/legacy', { note: 'x' })).json().code).toBe('reauth_required');
    expect(
      (await stale.post('/api/v1/legacy/contacts', { name: 'A', email: CONTACT, locale: 'en' })).json().code,
    ).toBe('reauth_required');
  });

  it('warns 14, 7 and 1 day before, then emails the kit to verified contacts only', async () => {
    await enable('email');
    await addChannel();
    await addVerifiedContact();
    // An unverified contact gets nothing.
    await c.post('/api/v1/legacy/contacts', {
      name: 'Pat',
      email: 'pending@example-mail.test',
      locale: 'en',
    });
    // Something for the kit: a critical account with a key and stored recovery codes.
    const key = (
      await c.post('/api/v1/security-keys', { kind: 'hardware', label: 'Blue key', location: 'Desk drawer' })
    ).json();
    const ident = (
      await c.post('/api/v1/identities', { type: 'email', value: 'backup@example-mail.test' })
    ).json();
    const acc = (
      await c.post('/api/v1/accounts', {
        domain: 'example-bank.test',
        tier: 'critical',
        recovery: { emailIdentityId: ident.id, codesStored: true },
        codesLocation: 'Fire safe',
      })
    ).json();
    expect(
      (await c.put(`/api/v1/security-keys/${key.id}/accounts`, { accountIds: [acc.id] })).statusCode,
    ).toBe(200);
    expect(
      (await c.put('/api/v1/legacy', { enabled: true, note: 'The safe code is with Mum.' })).statusCode,
    ).toBe(200);
    mails = [];

    const t0 = Date.now();
    await lastSeen(100, t0); // period 90 days: overdue by 10, so the warnings come first, one per gap
    expect(await h.ctx.legacy.step(userId, t0)).toBe('warned');
    expect(await h.ctx.legacy.step(userId, t0 + 1000)).toBe('idle'); // gap
    expect(await h.ctx.legacy.step(userId, t0 + LEGACY_GAP_MS)).toBe('warned');
    expect(await h.ctx.legacy.step(userId, t0 + 2 * LEGACY_GAP_MS)).toBe('warned');
    expect(await h.ctx.legacy.step(userId, t0 + 2.5 * LEGACY_GAP_MS)).toBe('idle');
    await h.ctx.worker.runDue();
    const warnings = pushes.filter((p) => String(p.url).startsWith('https://ntfy.example'));
    expect(warnings).toHaveLength(3);
    expect(Buffer.from(warnings[0]!.body!).toString()).toContain('3 day(s)');
    expect(mails).toHaveLength(0);

    expect(await h.ctx.legacy.step(userId, t0 + 3 * LEGACY_GAP_MS)).toBe('released');
    expect(await h.ctx.legacy.step(userId, t0 + 4 * LEGACY_GAP_MS)).toBe('idle');
    await h.ctx.worker.runDue();
    expect(mails).toHaveLength(1);
    const kit = mails[0]!;
    expect(kit.to).toBe(CONTACT);
    expect(kit.subject).toContain('emergency kit');
    expect(kit.text).toContain('The safe code is with Mum.');
    expect(kit.text).toContain('Blue key: kept at Desk drawer');
    expect(kit.text).toContain('example-bank.test');
    expect(kit.text).toContain('Their recovery codes are kept: Fire safe.');
    expect(kit.text).toContain('backup@example-mail.test');
    // The owner hears about it too.
    expect(pushes.filter((p) => String(p.url).startsWith('https://ntfy.example'))).toHaveLength(4);

    const audit = (await h.ctx.audit.list({ limit: 100 })).map((e: { action: string }) => e.action);
    expect(audit).toEqual(
      expect.arrayContaining(['legacy.warning_sent', 'legacy.released', 'legacy.kit_sent']),
    );
    expect((await state()).releasedAt).toBeTypeOf('number');

    // Re-arm starts over.
    const s = (await c.put('/api/v1/legacy', { enabled: true })).json() as LegacyState;
    expect(s.releasedAt).toBeNull();
    expect(s.warnAt.every((w) => w.sentAt === null)).toBe(true);
  });

  it('signing in (any browser request) resets the cycle; a CLI token does not count', async () => {
    await enable('email');
    await addChannel();
    await addVerifiedContact();
    await c.put('/api/v1/legacy', { enabled: true });
    const t0 = Date.now();
    await lastSeen(80, t0); // 10 days to go: the 14-day warning is due
    expect(await h.ctx.legacy.step(userId, t0)).toBe('warned');
    const s = await state(); // this request is activity
    expect(s.lastActiveAt).toBeGreaterThanOrEqual(t0);
    expect(s.warnAt.every((w) => w.sentAt === null)).toBe(true);
    expect(await h.ctx.legacy.step(userId, t0 + LEGACY_GAP_MS)).toBe('idle');

    // A cron'd CLI sync must not keep the account "alive".
    await c.post('/api/v1/me/client-secret/wraps', {
      kind: 'passphrase',
      credentialId: null,
      salt: 'A'.repeat(22),
      wrapped: 'B'.repeat(80),
    });
    const dev = (await c.post('/api/v1/cli/devices', { name: 'Laptop', wrapped: 'D'.repeat(80) })).json();
    const { token } = (await h.client().post('/api/v1/cli/enroll', { enrollToken: dev.enrollToken })).json();
    await lastSeen(80);
    const before = (await h.ctx.users.byId(userId))!.lastActiveAt;
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/score',
      headers: { authorization: `Bearer ${token}`, origin: 'http://localhost:8080' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await h.ctx.users.byId(userId))!.lastActiveAt).toBe(before);
  });

  it('a warning that reaches no channel does not count, so nothing is released', async () => {
    await enable('email');
    await addChannel();
    await addVerifiedContact();
    await c.put('/api/v1/legacy', { enabled: true });
    h.ctx.h.sqlite!.client.prepare('UPDATE notification_channels SET enabled = 0').run();
    const t0 = Date.now();
    await lastSeen(200, t0);
    for (let i = 0; i < 6; i++) expect(await h.ctx.legacy.step(userId, t0 + i * LEGACY_GAP_MS)).toBe('idle');
  });

  it('removing the last verified contact turns it off; export and deletion', async () => {
    await enable('email');
    await addChannel();
    const id = await addVerifiedContact();
    await c.put('/api/v1/legacy', { enabled: true, note: 'hello' });
    const user = (await h.ctx.users.byId(userId))!;
    const exported = (await exportUser(h.ctx, user)).legacy;
    expect(exported).toMatchObject({
      enabled: true,
      note: 'hello',
      contacts: [{ name: 'Sam', email: CONTACT }],
    });
    expect(JSON.stringify(exported)).not.toContain('codeHash');
    expect((await c.req('DELETE', `/api/v1/legacy/contacts/${id}`)).json().enabled).toBe(false);
  });

  it('the kit email is plain text in the contact language, with control characters stripped', () => {
    const mail = legacyKitEmail(
      {
        owner: 'Lina\r\nBcc: x@evil.test',
        inactivityDays: 90,
        lastActiveAt: Date.UTC(2026, 0, 2),
        note: 'note\u0007',
        accounts: [],
        keys: [],
        identities: new Map(),
        drills: [],
      },
      'ar',
    );
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text).toMatch(/[؀-ۿ]/);
    expect(mail.text).not.toContain('\u0007');
    expect(mail.text).toContain('90');
  });
});
