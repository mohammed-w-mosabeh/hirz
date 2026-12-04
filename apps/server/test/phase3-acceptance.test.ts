import { afterEach, describe, expect, it } from 'vitest';
import type {
  ApiTokenCreated,
  AssistList,
  AssistView,
  Checklist,
  ConnectedApps,
  FindingList,
  LegacyState,
  ProgramList,
} from '@hirz/shared';
import { exportUser } from '../src/data/export.ts';
import { LEGACY_GAP_MS } from '../src/legacy/service.ts';
import type { Mailer } from '../src/notify/service.ts';
import type { TransportRequest } from '../src/egress/transport.ts';
import { completeSetup, makeHarness, registerPasskey, type Client, type Harness } from './harness.ts';

/**
 * Phase 3 "done when" (PLAN §16): the Phase 3 lines working together, as one flow through the public API.
 * Fake mailer and transport only. Each feature's own test covers its details; covered elsewhere and not
 * repeated here: history import (history.spec), agent posture (devices.spec), self-hosted services
 * (services.test), username exposure (handles.test), OIDC (oidc.spec), `hirz scan domain` (cli scan.test).
 *
 * - the account map finds the recovery hub and the shared critical mailbox;
 * - a manual device, connected-apps review, a broker request, a program and a custom profile all feed
 *   findings and the score;
 * - a read-only API token sees the same score and nothing private;
 * - a household admin helps a member through an assist session the member allowed;
 * - the dead man's switch warns three times, then emails the kit, with no secrets, to the verified contact;
 * - the export carries all of it and no token, hash or code.
 */

const DAY = 86_400_000;
const CONTACT = 'trusted.friend@example-mail.test';
const MAILBOX = 'me@fastmail.com';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('Phase 3 done-when', () => {
  it('account map → posture inputs → API token → assist → legacy release → export', async () => {
    const mails: Parameters<Mailer['send']>[0][] = [];
    const pushes: TransportRequest[] = [];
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
    const H = h;
    const { c, userId } = await completeSetup(H);
    const open = async (cl: Client = c) =>
      ((await cl.get('/api/v1/findings')).json() as FindingList).findings.filter((f) => f.status === 'open');

    // ---- Account map: one mailbox recovers everything, including the bank. ----
    const mailbox = (
      await c.post('/api/v1/identities', { type: 'email', value: MAILBOX, label: 'Main' })
    ).json() as {
      id: string;
    };
    const fm = (await c.post('/api/v1/accounts', { domain: 'fastmail.com', tier: 'normal' })).json() as {
      id: string;
    };
    const bank = (
      await c.post('/api/v1/accounts', {
        domain: 'example-bank.test',
        tier: 'critical',
        identityId: mailbox.id,
        recovery: { emailIdentityId: mailbox.id, codesStored: true },
        codesLocation: 'Fire safe',
      })
    ).json() as { id: string };
    for (const d of ['a.example', 'b.example', 'c.example', 'd.example', 'e.example'])
      expect((await c.post('/api/v1/accounts', { domain: d, identityId: mailbox.id })).statusCode).toBe(200);
    let kinds = (await open()).map((f) => f.kind);
    expect(kinds).toContain('crit_blast_hub');
    expect(kinds).toContain('id_critical_email_shared');
    expect(
      (await open()).find((f) => f.kind === 'crit_blast_hub')?.subject.accountId,
      'the mailbox is the hub',
    ).toBe(fm.id);

    // ---- Devices, connected apps, data brokers, programs, custom profile. ----
    expect(
      (await c.post('/api/v1/devices', { name: 'My phone', kind: 'phone', os: 'android' })).statusCode,
    ).toBe(200);
    await c.post('/api/v1/accounts', { domain: 'accounts.google.com', tier: 'critical' });
    expect(
      ((await c.get('/api/v1/connected-apps')).json() as ConnectedApps).platforms.find(
        (p) => p.platform === 'google',
      )?.due,
    ).toBe(true);
    expect(
      (
        await c.post('/api/v1/broker-requests', {
          custom: { name: 'Local Lists Ltd', website: 'lists.example' },
          law: 'uk_gdpr',
        })
      ).statusCode,
    ).toBe(200);
    expect((await c.post('/api/v1/programs/email_30min/enroll')).statusCode).toBe(200);
    expect(
      ((await c.get('/api/v1/programs')).json() as ProgramList).programs.find((p) => p.key === 'email_30min')
        ?.enrollment,
    ).not.toBeNull();
    kinds = (await open()).map((f) => f.kind);
    expect(kinds).toEqual(expect.arrayContaining(['dev_review_due', 'apps_review_due']));
    const before = (await c.get('/api/v1/score')).json();
    expect((await c.put('/api/v1/profile/pillars', { pillars: { critical: 3 } })).statusCode).toBe(200);
    const after = (await c.get('/api/v1/score')).json();
    expect(after.total).not.toBe(before.total);

    // ---- A read-only API token: same score, nothing private, no writes. ----
    const { token } = (
      await c.post('/api/v1/me/tokens', { name: 'Homepage', scopes: ['read'] })
    ).json() as ApiTokenCreated;
    const asToken = (method: string, url: string) =>
      H.app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${token}` } });
    expect((await asToken('GET', '/api/v1/score')).json().total).toBe(after.total);
    for (const [m, u] of [
      ['GET', '/api/v1/me/export'],
      ['GET', '/api/v1/legacy'],
      ['POST', '/api/v1/accounts'],
    ] as const)
      expect((await asToken(m, u)).json().code, `${m} ${u}`).toBe('forbidden');

    // ---- Household: the admin helps a member who allowed it. ----
    await c.post('/api/v1/household', { name: 'Home' });
    const invite = (await c.post('/api/v1/household/invites', { role: 'member' })).json().token as string;
    const gran = H.client();
    const granId = (
      await gran.post(`/api/v1/invites/${invite}/accept`, {
        displayName: 'Gran',
        handle: 'gran',
        locale: 'en',
      })
    ).json().userId as string;
    await registerPasskey(H, gran);
    await c.post(`/api/v1/household/members/${granId}/assist`);
    const req = ((await gran.get('/api/v1/household/assist')).json() as AssistList).sessions[0]!;
    await gran.post(`/api/v1/household/assist/${req.id}/accept`);
    const view = (await c.get(`/api/v1/household/assist/${req.id}`)).json() as AssistView;
    const item = view.checklist.find((i) => !i.autoDone)!.key;
    expect(
      (await c.put(`/api/v1/household/assist/${req.id}/checklist/${item}`, { state: 'done' })).statusCode,
    ).toBe(200);
    expect(
      ((await gran.get('/api/v1/checklist')).json() as Checklist).items.find((i) => i.key === item)?.state,
    ).toBe('done');
    await gran.post(`/api/v1/household/assist/${req.id}/end`);

    // ---- Digital legacy: three warnings, then the kit by email, no secrets. ----
    await H.ctx.providers.update('email', { enabled: true }, 'test');
    await H.ctx.providers.update('ntfy', { enabled: true }, 'test');
    await c.post('/api/v1/notifications/channels', {
      name: 'Phone',
      config: { type: 'ntfy', server: 'https://ntfy.example', topic: 'hirz_topic_1' },
    });
    const added = (
      await c.post('/api/v1/legacy/contacts', { name: 'Sam', email: CONTACT, locale: 'en' })
    ).json() as LegacyState;
    const code = /([A-Z2-9]{4}-[A-Z2-9]{4})/.exec(mails.at(-1)!.text)![1]!;
    expect(
      (await c.post(`/api/v1/legacy/contacts/${added.contacts[0]!.id}/verify`, { code })).json().verified,
    ).toBe(true);
    expect((await c.put('/api/v1/legacy', { enabled: true, note: 'Love you all.' })).json().blockers).toEqual(
      [],
    );
    mails.length = 0;
    const t0 = Date.now();
    await H.ctx.users.update(userId, { lastActiveAt: t0 - 100 * DAY });
    for (let i = 0; i < 3; i++)
      expect(await H.ctx.legacy.step(userId, t0 + i * LEGACY_GAP_MS)).toBe('warned');
    expect(await H.ctx.legacy.step(userId, t0 + 3 * LEGACY_GAP_MS)).toBe('released');
    await H.ctx.worker.runDue();
    expect(mails).toHaveLength(1);
    const kit = mails[0]!;
    expect(kit.to).toBe(CONTACT);
    expect(kit.text).toContain('example-bank.test');
    expect(kit.text).toContain('Fire safe');
    expect(kit.text).toContain(MAILBOX);
    expect(kit.text).toContain('Love you all.');
    expect(kit.text).not.toContain(token);
    expect(
      pushes.filter((p) => String(p.url).startsWith('https://ntfy.example')).length,
    ).toBeGreaterThanOrEqual(4);

    // ---- Export: everything, and no token, hash or code. ----
    const ex = await exportUser(H.ctx, (await H.ctx.users.byId(userId))!);
    expect(ex.devices).toHaveLength(1);
    expect(ex.legacy.contacts).toMatchObject([{ email: CONTACT }]);
    expect(ex.apiTokens).toMatchObject([{ name: 'Homepage', scopes: ['read'] }]);
    expect(ex.assistSessions).toMatchObject([{ as: 'admin', otherUserId: granId, status: 'ended' }]);
    const dump = JSON.stringify(ex);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(token.slice('hirz_pat_'.length));
    expect(dump).not.toContain(code.replace('-', ''));
    expect(dump).not.toMatch(/token_?hash|code_?hash/i);
    expect(bank.id).toBeTypeOf('string');
  });
});
