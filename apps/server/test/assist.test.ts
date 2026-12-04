import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistList, AssistView, Checklist, Week } from '@hirz/shared';
import { exportUser } from '../src/data/export.ts';
import { completeSetup, makeHarness, registerPasskey, type Client, type Harness } from './harness.ts';

/** Household assist sessions (ADR 0041). */

let h: Harness;
let admin: Client;
let adminId: string;
let member: Client;
let memberId: string;
let other: Client;

async function join(role: 'member' | 'dependent', handle: string) {
  const token = (await admin.post('/api/v1/household/invites', { role })).json().token as string;
  const c = h.client();
  const id = (
    await c.post(`/api/v1/invites/${token}/accept`, {
      displayName: handle,
      handle,
      locale: 'en',
      acknowledgeDependent: true,
    })
  ).json().userId as string;
  await registerPasskey(h, c);
  return { c, id };
}

beforeEach(async () => {
  h = await makeHarness();
  ({ c: admin, userId: adminId } = await completeSetup(h));
  await admin.post('/api/v1/household', { name: 'Home' });
  ({ c: member, id: memberId } = await join('member', 'gran'));
  ({ c: other } = await join('member', 'cousin'));
  // Something for this week's tasks: a critical account without 2FA.
  await member.post('/api/v1/accounts', { domain: 'mail.example', tier: 'critical' });
});
afterEach(async () => h.close());

const list = async (c: Client) => ((await c.get('/api/v1/household/assist')).json() as AssistList).sessions;
const code = (res: { json(): { code?: string } }) => res.json().code;
const sql = () => h.ctx.h.sqlite!.client;

async function startSession() {
  expect((await admin.post(`/api/v1/household/members/${memberId}/assist`)).statusCode).toBe(200);
  const [req] = await list(member);
  expect(req).toMatchObject({ status: 'requested', as: 'member', adminId, memberId });
  return req!.id;
}

describe('assist sessions', () => {
  it('nothing before the member accepts; then the admin ticks items and tasks for them, audited', async () => {
    const id = await startSession();
    expect((await list(admin))[0]).toMatchObject({ id, status: 'requested', as: 'admin' });
    expect(code(await admin.get(`/api/v1/household/assist/${id}`))).toBe('not_found');
    // Someone else can't accept it.
    expect(code(await other.post(`/api/v1/household/assist/${id}/accept`))).toBe('not_found');
    expect(code(await admin.post(`/api/v1/household/assist/${id}/accept`))).toBe('not_found');

    expect((await member.post(`/api/v1/household/assist/${id}/accept`)).statusCode).toBe(200);
    let view = (await admin.get(`/api/v1/household/assist/${id}`)).json() as AssistView;
    expect(view.session.status).toBe('active');
    expect(view.session.expiresAt - Date.now()).toBeGreaterThan(115 * 60_000);
    expect(view.checklist.length).toBeGreaterThan(0);
    expect(view.checklist.every((i) => i.state === 'todo' && i.applicable)).toBe(true);
    expect(view.tasks.length).toBeGreaterThan(0);

    const item = view.checklist.find((i) => !i.autoDone)!.key;
    const res = await admin.put(`/api/v1/household/assist/${id}/checklist/${item}`, { state: 'done' });
    expect(res.statusCode, res.body).toBe(200);
    view = res.json() as AssistView;
    expect(view.checklist.map((i) => i.key)).not.toContain(item);
    const mine = (await member.get('/api/v1/checklist')).json() as Checklist;
    expect(mine.items.find((i) => i.key === item)?.state).toBe('done');

    const task = view.tasks[0]!.id;
    expect(
      (await admin.patch(`/api/v1/household/assist/${id}/tasks/${task}`, { status: 'done' })).statusCode,
    ).toBe(200);
    const week = (await member.get('/api/v1/tasks/week')).json() as Week;
    expect(week.tasks.find((t) => t.id === task)?.status).toBe('done');

    const audit = (await h.ctx.audit.list({ limit: 100 })) as {
      action: string;
      actor: string | null;
      target: string | null;
    }[];
    const changes = audit.filter((e) => e.action === 'assist.checklist' || e.action === 'assist.task');
    expect(changes).toHaveLength(2);
    expect(changes.every((e) => e.actor === adminId && e.target === memberId)).toBe(true);

    // The member ends it: everything stops.
    await member.post(`/api/v1/household/assist/${id}/end`);
    expect(code(await admin.get(`/api/v1/household/assist/${id}`))).toBe('not_found');
    expect(await list(member)).toEqual([]);
  });

  it('a request lapses after 15 minutes and a session after 2 hours', async () => {
    const id = await startSession();
    sql()
      .prepare('UPDATE assist_sessions SET expires_at = ? WHERE id = ?')
      .run(Date.now() - 1, id);
    expect(code(await member.post(`/api/v1/household/assist/${id}/accept`))).toBe('not_found');
    expect(await list(member)).toEqual([]);

    const id2 = await startSession();
    await member.post(`/api/v1/household/assist/${id2}/accept`);
    sql()
      .prepare('UPDATE assist_sessions SET expires_at = ? WHERE id = ?')
      .run(Date.now() - 1, id2);
    expect(code(await admin.get(`/api/v1/household/assist/${id2}`))).toBe('not_found');
  });

  it('only admins ask, one open request per member, never for yourself', async () => {
    expect(code(await member.post(`/api/v1/household/members/${adminId}/assist`))).toBe('forbidden');
    expect(code(await admin.post(`/api/v1/household/members/${adminId}/assist`))).toBe('conflict');
    await startSession();
    expect(code(await admin.post(`/api/v1/household/members/${memberId}/assist`))).toBe('conflict');
  });

  it('stops when the member leaves or the admin loses the role', async () => {
    const id = await startSession();
    await member.post(`/api/v1/household/assist/${id}/accept`);
    expect((await admin.get(`/api/v1/household/assist/${id}`)).statusCode).toBe(200);
    sql().prepare("UPDATE household_members SET role = 'member' WHERE user_id = ?").run(adminId);
    expect(code(await admin.get(`/api/v1/household/assist/${id}`))).toBe('not_found');
    sql().prepare("UPDATE household_members SET role = 'admin' WHERE user_id = ?").run(adminId);
    expect((await admin.get(`/api/v1/household/assist/${id}`)).statusCode).toBe(200);
    await member.req('DELETE', `/api/v1/household/members/${memberId}`);
    expect(code(await admin.get(`/api/v1/household/assist/${id}`))).toBe('not_found');
  });

  it('is in the export on both sides and goes with the household', async () => {
    const id = await startSession();
    await member.post(`/api/v1/household/assist/${id}/accept`);
    const ex = (await exportUser(h.ctx, (await h.ctx.users.byId(memberId))!)).assistSessions;
    expect(ex).toMatchObject([{ as: 'member', otherUserId: adminId, status: 'active' }]);
    const exA = (await exportUser(h.ctx, (await h.ctx.users.byId(adminId))!)).assistSessions;
    expect(exA).toMatchObject([{ as: 'admin', otherUserId: memberId }]);
    sql().prepare('DELETE FROM households').run();
    expect(sql().prepare('SELECT COUNT(*) AS n FROM assist_sessions').get()).toEqual({ n: 0 });
  });
});
