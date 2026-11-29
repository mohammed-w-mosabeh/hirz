import { afterEach, describe, expect, it } from 'vitest';
import type { AccountList, Activity, FindingList, Score, ScoreHistory, SpofReport, Week } from '@hirz/shared';
import { ensureDemo, seedDemo } from '../src/demo/seed.ts';
import { makeHarness, type Client, type Harness } from './harness.ts';

/** Demo mode: seeded fake data, read-only, nightly reset (ADR 0018). */

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function demo(): Promise<{ h: Harness; c: Client }> {
  h = await makeHarness({ HIRZ_DEMO_MODE: 'true' });
  const c = h.client();
  const res = await c.post('/api/v1/demo/login');
  expect(res.statusCode, res.body).toBe(200);
  return { h, c };
}

describe('demo mode', () => {
  it('is unavailable outside demo mode', async () => {
    h = await makeHarness();
    expect((await h.client().post('/api/v1/demo/login')).json().code).toBe('not_found');
  });

  it('seeds a complete, believable instance', async () => {
    const { c } = await demo();
    expect((await c.get('/api/v1/setup/status')).json()).toMatchObject({
      setupComplete: true,
      demoMode: true,
    });
    expect((await c.get('/api/v1/me')).json().user).toMatchObject({ handle: 'demo' });

    const score = (await c.get('/api/v1/score')).json() as Score;
    expect(score.total).toBeGreaterThan(0);
    expect(score.total).toBeLessThan(100);
    const kinds = new Set(
      ((await c.get('/api/v1/findings')).json() as FindingList).findings.map((f) => f.kind),
    );
    for (const k of [
      'pw_breached',
      'pw_reused',
      'pw_weak',
      'breach_unresolved',
      'service_breached',
      'twofa_weak',
      'checklist_item',
    ])
      expect(kinds.has(k as never), k).toBe(true);
    const week = (await c.get('/api/v1/tasks/week')).json() as Week;
    expect(week.tasks.length).toBe(5);
    expect(week.streak).toBeGreaterThanOrEqual(5);
    const activity = (await c.get('/api/v1/activity?days=120')).json() as Activity;
    expect(activity.days.filter((d) => d.count > 0).length).toBeGreaterThanOrEqual(10);
    const history = (await c.get('/api/v1/score/history?days=90')).json() as ScoreHistory;
    expect(history.points.length).toBeGreaterThanOrEqual(70);
    const accounts = (await c.get('/api/v1/accounts')).json() as AccountList;
    expect(accounts.accounts.length).toBe(8);
    const spof = (await c.get('/api/v1/accounts/sms-spof')).json() as SpofReport;
    expect(spof.groups[0]!.accounts.length).toBeGreaterThanOrEqual(2);
    // Only example/fictional data and real public domains: no real-looking personal emails.
    const ids = (await c.get('/api/v1/identities')).json();
    expect(ids.identities.map((i: { value: string }) => i.value).sort()).toEqual([
      '+15550100123',
      'sam.demo@example.com',
    ]);
  });

  it('is read-only apart from entering and leaving', async () => {
    const { c, h } = await demo();
    for (const [method, url, body] of [
      ['POST', '/api/v1/accounts', { domain: 'x.example' }],
      ['PATCH', '/api/v1/me', { locale: 'ar' }],
      ['PUT', '/api/v1/checklist/backups', { state: 'todo' }],
      ['POST', '/api/v1/setup', {}],
      ['DELETE', '/api/v1/me', { confirm: 'demo' }],
      ['PUT', '/api/v1/providers/xposedornot', { enabled: true }],
    ] as const) {
      const res = await c.req(method, url, body);
      expect(res.statusCode, url).toBe(403);
      expect(res.json().code, url).toBe('demo_read_only');
    }
    expect(h.ctx.egress.enabled).toBe(false);
    expect((await c.post('/api/v1/auth/logout')).statusCode).toBeLessThan(300);
    expect((await c.get('/api/v1/me')).statusCode).toBe(401);
  });

  it('resets: a fresh seed replaces whatever changed, and is skipped within a day', async () => {
    const { h } = await demo();
    const user = (await h.ctx.users.byHandle('demo'))!;
    await h.ctx.checklist.set(user.id, 'backups', 'todo');
    expect(await ensureDemo(h.ctx)).toBe(false);
    await seedDemo(h.ctx);
    const fresh = (await h.ctx.users.byHandle('demo'))!;
    expect(fresh.id).not.toBe(user.id);
    expect((await h.ctx.checklist.forUser(fresh.id)).get('backups')!.state).toBe('done');
    expect(await ensureDemo(h.ctx, Date.now() + 2 * 86_400_000)).toBe(true);
    await h.ctx.worker.schedule();
    expect((await h.ctx.jobs.list()).map((j) => j.kind)).toContain('demo-reset');
  });
});
