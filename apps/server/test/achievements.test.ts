import { afterEach, describe, expect, it } from 'vitest';
import type { AchievementList } from '@hirz/shared';
import { earned, type AchievementFacts } from '../src/achievements/service.ts';
import { exportUser } from '../src/data/export.ts';
import { purgeUserData } from '../src/data/purge.ts';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/** Achievements / badges (ADR 0036). */

const base: AchievementFacts = {
  imports: 0,
  findings: [],
  criticalAccounts: 0,
  total: null,
  streak: 0,
  checks: { drill_done: false, device_added: false, broker_request: false, household_members: false },
  programsCompleted: 0,
  programsTotal: 5,
};

describe('achievement rules', () => {
  it('nothing is earned from an empty account', () => {
    expect([...earned(base)]).toEqual([]);
  });

  it('"no bad findings" badges need the data behind them, not just an absence of findings', () => {
    // No import → no unique-passwords badge; no critical account → no critical-account badges.
    expect(earned(base).has('unique_passwords')).toBe(false);
    expect(earned(base).has('critical_2fa')).toBe(false);
    const got = earned({ ...base, imports: 1, criticalAccounts: 2 });
    expect([...got].sort()).toEqual(
      ['critical_2fa', 'first_import', 'phishing_resistant', 'recovery_ready', 'unique_passwords'].sort(),
    );
  });

  it('open or snoozed findings block a badge; resolved and ignored ones do not', () => {
    const f = (kind: string, status: string, tier = 'critical') => ({ kind, status, tier });
    const facts = { ...base, imports: 1, criticalAccounts: 1 };
    expect(earned({ ...facts, findings: [f('pw_reused', 'open')] }).has('unique_passwords')).toBe(false);
    expect(earned({ ...facts, findings: [f('pw_reused', 'snoozed')] }).has('unique_passwords')).toBe(false);
    expect(earned({ ...facts, findings: [f('pw_reused', 'resolved')] }).has('unique_passwords')).toBe(true);
    // 2FA missing only matters on critical accounts.
    expect(earned({ ...facts, findings: [f('twofa_missing', 'open', 'normal')] }).has('critical_2fa')).toBe(
      true,
    );
    expect(earned({ ...facts, findings: [f('twofa_missing', 'open')] }).has('critical_2fa')).toBe(false);
    expect(earned({ ...facts, findings: [f('crit_recovery_contact', 'open')] }).has('recovery_ready')).toBe(
      false,
    );
  });

  it('score, streak, programs and the other facts', () => {
    const got = earned({
      ...base,
      total: 90,
      streak: 4,
      checks: { drill_done: true, device_added: true, broker_request: true, household_members: true },
      programsCompleted: 5,
    });
    for (const k of [
      'score_70',
      'score_90',
      'streak_4',
      'first_drill',
      'device_secured',
      'broker_request',
      'family',
      'first_program',
      'all_programs',
    ] as const)
      expect(got.has(k)).toBe(true);
    expect(earned({ ...base, total: 69.99 }).has('score_70')).toBe(false);
    expect(earned({ ...base, programsCompleted: 1 }).has('all_programs')).toBe(false);
    expect(earned({ ...base, programsTotal: 0 }).has('all_programs')).toBe(false);
  });
});

describe('achievements API', () => {
  let h: Harness;
  afterEach(async () => h.close());

  it('earned on read with a date that sticks, opt-out stops new badges, export and purge', async () => {
    h = await makeHarness();
    const { c, userId } = await completeSetup(h);
    const list = async () => (await c.get('/api/v1/achievements')).json() as AchievementList;
    const when = (l: AchievementList, k: string) => l.achievements.find((a) => a.key === k)!.earnedAt;

    let l = await list();
    expect(l.enabled).toBe(true);
    expect(l.achievements.every((a) => a.earnedAt === null)).toBe(true);

    // A critical mailbox with no 2FA data recorded: critical_2fa is not earned while twofa_missing is open.
    await c.post('/api/v1/accounts', { domain: 'gmail.com' });
    l = await list();
    expect(when(l, 'critical_2fa')).toBeNull();

    // Opt out: nothing new is awarded, even when earned.
    const off = await c.req('PUT', '/api/v1/achievements/settings', { enabled: false });
    expect(off.statusCode).toBe(200);
    expect((off.json() as AchievementList).enabled).toBe(false);
    await c.post('/api/v1/programs/email_30min/enroll');
    for (const item of ['passkeys_critical', 'recovery_codes_offline', 'email_rules_check', 'breach_alerts'])
      await c.req('PUT', `/api/v1/checklist/${item}`, { state: 'done' });
    await c.req('PUT', '/api/v1/connected-apps/google/review', {});
    await c.get('/api/v1/programs'); // completes the program → hook runs, but the user opted out
    expect(when(await list(), 'first_program')).toBeNull();
    expect((await c.req('PUT', '/api/v1/achievements/settings', { enabled: 'yes' })).statusCode).toBe(400);

    // Back in: the completed program is picked up on the next read and the date then sticks.
    await c.req('PUT', '/api/v1/achievements/settings', { enabled: true });
    l = await list();
    const first = when(l, 'first_program');
    expect(first).not.toBeNull();
    expect(when(l, 'all_programs')).toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    expect(when(await list(), 'first_program')).toBe(first);

    // The program hook awards on completion (opted in), without a page visit.
    const t = h.ctx.h.t.achievements;
    await h.ctx.h.db.delete(t);
    await h.ctx.achievements.programCompleted(userId);
    expect((await h.ctx.h.db.select().from(t)).map((r) => r.key)).toEqual(['first_program']);

    // The nightly job refreshes every user.
    await h.ctx.h.db.delete(t);
    await h.ctx.achievements.handlers.achievements!({} as never);
    expect((await h.ctx.h.db.select().from(t)).map((r) => r.key)).toContain('first_program');

    const user = (await h.ctx.users.byId(userId))!;
    expect((await exportUser(h.ctx, user)).achievements.length).toBeGreaterThan(0);
    await purgeUserData(h.ctx.h, userId);
    expect(await h.ctx.h.db.select().from(t)).toEqual([]);
  });
});
