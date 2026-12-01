import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProgramList } from '@hirz/shared';
import { loadChecklist } from '../src/checklist/catalog.ts';
import { exportUser } from '../src/data/export.ts';
import { purgeUserData } from '../src/data/purge.ts';
import { loadPrograms } from '../src/programs/service.ts';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/** Guided programs (ADR 0035). */

const WEEK = 7 * 86_400_000;

describe('program definitions', () => {
  const keys = new Set(loadChecklist().map((i) => i.key));
  it('the bundled programs load against the real checklist', () => {
    const defs = loadPrograms(keys);
    expect(defs.map((d) => d.key)).toEqual([
      'email_30min',
      'password_manager',
      'family_baseline',
      'high_risk',
      'freelancer',
    ]);
  });
  it('unknown checklist items, unknown checks and duplicate steps are refused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hirz-programs-'));
    const write = (body: string) => {
      const p = join(dir, `${Math.random()}.yaml`);
      writeFileSync(p, body);
      return p;
    };
    const one = (step: string) => `programs:\n  - key: p1\n    minutes: 5\n    weeks:\n      - - ${step}\n`;
    expect(() => loadPrograms(keys, write(one('{ kind: checklist, ref: no_such_item }')))).toThrow(
      /unknown checklist/,
    );
    expect(() => loadPrograms(keys, write(one('{ kind: check, ref: moon_landing }')))).toThrow(
      /unknown check/,
    );
    expect(() =>
      loadPrograms(keys, write(`${one('{ kind: manual, ref: x_y }')}        - { kind: manual, ref: x_y }\n`)),
    ).toThrow(/duplicate step/);
  });
});

describe('programs API', () => {
  let h: Harness;
  afterEach(async () => h.close());

  it('enrol, steps tick from the checklist and checks, manual steps, weekly pacing, completion, leave', async () => {
    h = await makeHarness();
    const { c, userId } = await completeSetup(h);
    const list = async () => ((await c.get('/api/v1/programs')).json() as ProgramList).programs;
    const prog = async (key: string) => (await list()).find((p) => p.key === key)!;

    expect((await list()).every((p) => p.enrollment === null)).toBe(true);
    expect((await c.post('/api/v1/programs/nope/enroll')).statusCode).toBe(404);
    expect((await c.post('/api/v1/programs/email_30min/enroll')).statusCode).toBe(200);
    let p = await prog('email_30min');
    expect(p.enrollment).toMatchObject({ completedAt: null, currentWeek: 0 });
    expect(p.steps.every((s) => s.open && !s.done)).toBe(true);

    // A check step: the main mailbox as a critical account.
    await c.post('/api/v1/accounts', { domain: 'gmail.com' });
    p = await prog('email_30min');
    expect(p.steps.find((s) => s.id === 'check:email_account_critical')?.done).toBe(true);

    // Checklist steps and the connected-apps review finish it.
    for (const item of ['passkeys_critical', 'recovery_codes_offline', 'email_rules_check', 'breach_alerts'])
      expect((await c.req('PUT', `/api/v1/checklist/${item}`, { state: 'done' })).statusCode).toBe(200);
    await c.req('PUT', '/api/v1/connected-apps/google/review', {});
    p = await prog('email_30min');
    expect(p.steps.every((s) => s.done)).toBe(true);
    const completedAt = p.enrollment!.completedAt;
    expect(completedAt).not.toBeNull();
    // Completion sticks even if a step slips back.
    await c.req('PUT', '/api/v1/checklist/email_rules_check', { state: 'todo' });
    expect((await prog('email_30min')).enrollment?.completedAt).toBe(completedAt);

    // Weekly pacing and manual steps.
    await c.post('/api/v1/programs/password_manager/enroll');
    p = await prog('password_manager');
    expect(p.steps.filter((s) => s.open).map((s) => s.week)).toEqual([0, 0, 0]);
    const put = (step: string, done: boolean) =>
      c.req('PUT', `/api/v1/programs/password_manager/steps/${step}`, { done });
    expect((await put('manual:pm_choose', true)).statusCode).toBe(200);
    expect((await prog('password_manager')).steps.find((s) => s.id === 'manual:pm_choose')?.done).toBe(true);
    expect((await put('checklist:unique_passwords', true)).statusCode).toBe(400);
    expect((await put('manual:not_in_program', true)).statusCode).toBe(404);
    expect(
      (await c.req('PUT', '/api/v1/programs/freelancer/steps/manual:freelancer_client_files', { done: true }))
        .statusCode,
    ).toBe(409); // not enrolled
    const t = h.ctx.h.t.programEnrollments;
    await h.ctx.h.db.update(t).set({ startedAt: Date.now() - 1.5 * WEEK });
    p = await prog('password_manager');
    expect(p.enrollment?.currentWeek).toBe(1);
    expect(p.steps.filter((s) => !s.open).every((s) => s.week === 2)).toBe(true);
    await h.ctx.h.db.update(t).set({ startedAt: Date.now() - 30 * WEEK });
    expect((await prog('password_manager')).enrollment?.currentWeek).toBe(2); // capped at the last week

    const user = (await h.ctx.users.byId(userId))!;
    expect((await exportUser(h.ctx, user)).programs).toHaveLength(2);
    expect((await c.req('DELETE', '/api/v1/programs/password_manager')).statusCode).toBe(200);
    expect((await prog('password_manager')).enrollment).toBeNull();
    await purgeUserData(h.ctx.h, userId);
    expect((await list()).every((x) => x.enrollment === null)).toBe(true);
  });
});
