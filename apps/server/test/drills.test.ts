import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account, Drill, DrillList, Finding } from '@hirz/shared';
import { addMonths, drillItems } from '../src/drills/service.ts';
import { addUser, completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Recovery fire drills (ADR 0022). */

const DAY = 86_400_000;
let h: Harness;
let c: Client;
let userId: string;

beforeEach(async () => {
  h = await makeHarness();
  ({ c, userId } = await completeSetup(h));
});
afterEach(async () => h.close());

const RECOVERY = { emailIdentityId: null, phoneIdentityId: null, codesStored: true, verified: false };
const critical = async (domain: string, extra: Record<string, unknown> = {}) =>
  (
    await c.post('/api/v1/accounts', { domain, tier: 'critical', recovery: RECOVERY, ...extra })
  ).json() as Account;
const drills = async () => (await c.get('/api/v1/drills')).json() as DrillList;
const user = async () => (await h.ctx.users.byId(userId))!;
const openKinds = async (now: number) => {
  const ev = await h.ctx.findingsService.evaluate(await user(), now);
  return ev.rows.filter((r) => r.status === 'open').map((r) => `${r.kind}:${r.subjectId}`);
};

describe('drill helpers', () => {
  it('adds calendar months, clamping the day', () => {
    expect(new Date(addMonths(Date.UTC(2026, 0, 31), 1)).toISOString().slice(0, 10)).toBe('2026-02-28');
    expect(new Date(addMonths(Date.UTC(2026, 7, 15, 9), 6)).toISOString()).toBe('2027-02-15T09:00:00.000Z');
  });
  it('items follow what the account has', () => {
    const r = { emailIdentityId: null, phoneIdentityId: null, codesStored: false, verified: false };
    expect(drillItems({ recovery: r, keyIds: [] })).toEqual([]);
    expect(
      drillItems({ recovery: { ...r, codesStored: true, phoneIdentityId: 'idn' }, keyIds: ['k'] }),
    ).toEqual(['codes', 'contact', 'backup_key']);
  });
});

describe('recovery drills', () => {
  it('creates one pending drill per critical account with something to check, due now', async () => {
    const a = await critical('mail.example');
    await c.post('/api/v1/accounts', { domain: 'nothing.example', tier: 'critical' }); // nothing to check
    await c.post('/api/v1/accounts', { domain: 'shop.example', tier: 'normal', recovery: RECOVERY });
    const before = Date.now();
    const list = await drills();
    expect(list.months).toBe(6);
    expect(list.pending).toHaveLength(1);
    expect(list.pending[0]).toMatchObject({ accountId: a.id, status: 'pending', items: ['codes'] });
    expect(list.pending[0]!.dueAt).toBeGreaterThanOrEqual(before - 1000);
    expect((await drills()).pending).toHaveLength(1); // idempotent

    // No longer critical: the pending drill goes away.
    await c.req('PATCH', `/api/v1/accounts/${a.id}`, { tier: 'high' });
    expect((await drills()).pending).toEqual([]);
  });

  it('overdue after 14 days is a finding; completing passes it and schedules the next one', async () => {
    const a = await critical('mail.example');
    const [d] = (await drills()).pending;
    const now = Date.now();
    expect(await openKinds(now + 13 * DAY)).not.toContain(`drill_overdue:${a.id}`);
    expect(await openKinds(now + 15 * DAY)).toContain(`drill_overdue:${a.id}`);

    const res = await c.post(`/api/v1/drills/${d!.id}/complete`, { items: { codes: 'ok' } });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as Drill).status).toBe('passed');
    const list = await drills();
    expect(list.history.map((x) => x.status)).toEqual(['passed']);
    expect(list.pending).toHaveLength(1);
    const due = list.pending[0]!.dueAt;
    expect(due).toBeGreaterThan(Date.now() + 170 * DAY);
    expect(due).toBeLessThan(Date.now() + 190 * DAY);
    expect(await openKinds(Date.now())).not.toContain(`drill_overdue:${a.id}`);
    const acc = ((await c.get('/api/v1/accounts')).json().accounts as Account[]).find((x) => x.id === a.id)!;
    expect(acc.lastReviewedAt).not.toBeNull();

    // A shorter interval moves the pending drill closer.
    const shorter = (await c.req('PUT', '/api/v1/drills/settings', { months: 3 })).json() as DrillList;
    expect(shorter.months).toBe(3);
    expect(shorter.pending[0]!.dueAt).toBeLessThan(due - 80 * DAY);
    expect((await c.req('PUT', '/api/v1/drills/settings', { months: 2 })).statusCode).toBe(400);
  });

  it('a failed drill is a finding until a later drill passes', async () => {
    const id = (await c.post('/api/v1/identities', { type: 'email', value: 'rec@example.test' })).json().id;
    const a = await critical('bank.example', { recovery: { ...RECOVERY, emailIdentityId: id } });
    let [d] = (await drills()).pending;
    expect(d!.items).toEqual(['codes', 'contact']);
    // Every applicable item needs an answer, nothing extra, and not all skipped.
    for (const items of [
      { codes: 'ok' },
      { codes: 'ok', contact: 'ok', backup_key: 'ok' },
      { codes: 'skipped', contact: 'skipped' },
      { codes: 'maybe', contact: 'ok' },
    ])
      expect(
        (await c.post(`/api/v1/drills/${d!.id}/complete`, { items })).statusCode,
        JSON.stringify(items),
      ).toBe(400);
    const r = (
      await c.post(`/api/v1/drills/${d!.id}/complete`, { items: { codes: 'failed', contact: 'skipped' } })
    ).json();
    expect(r.status).toBe('failed');
    expect(
      (await c.post(`/api/v1/drills/${d!.id}/complete`, { items: { codes: 'ok', contact: 'ok' } })).json()
        .code,
    ).toBe('conflict');
    expect(await openKinds(Date.now())).toContain(`drill_failed:${a.id}`);
    const findings = (await c.get('/api/v1/findings')).json().findings as Finding[];
    expect(findings.find((f) => f.kind === 'drill_failed')!.subject.label).toBe('bank.example');

    [d] = (await drills()).pending;
    await c.post(`/api/v1/drills/${d!.id}/complete`, { items: { codes: 'ok', contact: 'ok' } });
    expect(await openKinds(Date.now())).not.toContain(`drill_failed:${a.id}`);
    const audit = (await h.ctx.audit.list({ limit: 50 })).filter((e) => e.action === 'drill.complete');
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain('rec@example.test');
  });

  it('the scheduler job creates drills; other users can’t see or complete them', async () => {
    const a = await critical('mail.example');
    await h.ctx.drillService.handlers['drill-scheduler']!({} as never);
    const rows = await h.ctx.drills.forUser(userId);
    expect(rows.map((r) => r.accountId)).toEqual([a.id]);
    expect((await c.post(`/api/v1/drills/drl_nope/complete`, { items: { codes: 'ok' } })).json().code).toBe(
      'not_found',
    );
    // Another user's drill id behaves like a missing one, and their list is their own.
    const o = await addUser(h);
    expect(
      (await o.c.post(`/api/v1/drills/${rows[0]!.id}/complete`, { items: { codes: 'ok' } })).json().code,
    ).toBe('not_found');
    expect(((await o.c.get('/api/v1/drills')).json() as DrillList).pending).toEqual([]);
    expect((await drills()).pending[0]!.status).toBe('pending');
  });
});
