import { afterEach, describe, expect, it } from 'vitest';
import type { Checklist, ProfileView, Score } from '@hirz/shared';
import { exportUser } from '../src/data/export.ts';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/** Custom profiles: pillar multipliers and checklist item overrides (ADR 0037). */

describe('custom profile API', () => {
  let h: Harness;
  afterEach(async () => h.close());

  it('pillar multipliers reweight the score; null resets; out-of-range values are refused', async () => {
    h = await makeHarness();
    const { c, userId } = await completeSetup(h);
    const view = async () => (await c.get('/api/v1/profile')).json() as ProfileView;

    let v = await view();
    expect(v).toMatchObject({ profile: 'everyday', customized: false, itemOverrides: 0 });
    expect(v.pillars.find((p) => p.pillar === 'critical')).toMatchObject({ multiplier: 1, weight: 25 });

    const put = (pillars: Record<string, number | null>) => c.put('/api/v1/profile/pillars', { pillars });
    expect((await put({ devices: 0 })).statusCode).toBe(400);
    expect((await put({ devices: 3.5 })).statusCode).toBe(400);
    expect((await put({ moon: 1 })).statusCode).toBe(400);
    const res = await put({ devices: 3 });
    expect(res.statusCode).toBe(200);
    v = res.json() as ProfileView;
    expect(v.customized).toBe(true);
    expect(v.pillars.find((p) => p.pillar === 'devices')).toMatchObject({
      multiplier: 3,
      defaultMultiplier: 1,
      overridden: true,
      weight: 13.6, // 15 / 110
    });

    // The score uses it: the high-risk base keeps its other multipliers.
    await c.patch('/api/v1/me', { threatProfile: 'high_risk' });
    v = await view();
    expect(v.pillars.find((p) => p.pillar === 'critical')).toMatchObject({
      multiplier: 1.4,
      overridden: false,
    });
    expect(v.pillars.find((p) => p.pillar === 'devices')).toMatchObject({
      multiplier: 3,
      defaultMultiplier: 1.6,
    });
    const score = (await c.get('/api/v1/score')).json() as Score;
    const total = score.pillars.reduce((a, p) => a + p.weight, 0);
    expect(total).toBeCloseTo(1, 1);

    const exported = await exportUser(h.ctx, (await h.ctx.users.byId(userId))!);
    expect(exported.profileOverrides).toEqual({ pillars: { devices: 3 }, items: {} });
    expect(exported.achievementsEnabled).toBe(true);
    v = (await put({ devices: null })).json() as ProfileView;
    expect(v.customized).toBe(false);
    expect(v.pillars.find((p) => p.pillar === 'devices')).toMatchObject({
      multiplier: 1.6,
      overridden: false,
    });
  });

  it('item overrides change weight and applicability; they feed the checklist pillar; reset clears all', async () => {
    h = await makeHarness();
    const { c } = await completeSetup(h);
    const checklist = async () => (await c.get('/api/v1/checklist')).json() as Checklist;
    const item = (l: Checklist, k: string) => l.items.find((i) => i.key === k)!;
    const override = (k: string, body: unknown) => c.put(`/api/v1/checklist/${k}/override`, body);

    let l = await checklist();
    expect(item(l, 'security_key_backup')).toMatchObject({ applicable: false, overridden: false });
    expect(item(l, 'strong_passwords')).toMatchObject({ weight: 3, defaultWeight: 3 });
    const applicableBefore = l.progress.applicable;

    // An advanced item made to apply to Everyday, an essential one dropped, a weight raised.
    expect((await override('security_key_backup', { applicable: true })).statusCode).toBe(200);
    await override('twofa_important', { applicable: false });
    l = (await override('strong_passwords', { weight: 5 })).json() as Checklist;
    expect(l.customized).toBe(true);
    expect(item(l, 'security_key_backup')).toMatchObject({
      applicable: true,
      defaultApplicable: false,
      overridden: true,
    });
    expect(item(l, 'twofa_important').applicable).toBe(false);
    expect(item(l, 'strong_passwords')).toMatchObject({ weight: 5, defaultWeight: 3, overridden: true });
    expect(l.progress.applicable).toBe(applicableBefore); // one in, one out

    // The overridden weight reaches the score: a to-do item costs more of the checklist pillar.
    await c.put('/api/v1/checklist/password_manager', { state: 'done' });
    const checklistScore = async () =>
      ((await c.get('/api/v1/score')).json() as Score).pillars.find((p) => p.pillar === 'checklist')!.score!;
    const heavier = await checklistScore();

    expect((await override('strong_passwords', { weight: 0 })).statusCode).toBe(400);
    expect((await override('strong_passwords', { weight: 6 })).statusCode).toBe(400);
    expect((await override('no_such_item', { weight: 2 })).statusCode).toBe(404);
    expect((await override('strong_passwords', { colour: 'red' })).statusCode).toBe(400);

    // null resets one field; an item with nothing left is no longer overridden.
    l = (await override('strong_passwords', { weight: null })).json() as Checklist;
    expect(item(l, 'strong_passwords')).toMatchObject({ weight: 3, overridden: false });
    expect(await checklistScore()).toBeGreaterThan(heavier);
    expect(((await c.get('/api/v1/profile')).json() as ProfileView).itemOverrides).toBe(2);

    const reset = (await c.req('DELETE', '/api/v1/profile/custom')).json() as ProfileView;
    expect(reset).toMatchObject({ customized: false, itemOverrides: 0 });
    l = await checklist();
    expect(item(l, 'security_key_backup').applicable).toBe(false);
    expect(l.customized).toBe(false);
  });

  it('a corrupted stored value counts as no overrides rather than breaking the score', async () => {
    h = await makeHarness();
    const { c, userId } = await completeSetup(h);
    await h.ctx.users.update(userId, {
      settingsJson: { profileOverrides: { pillars: { devices: 'lots' } } },
    });
    expect((await c.get('/api/v1/score')).statusCode).toBe(200);
    expect(((await c.get('/api/v1/profile')).json() as ProfileView).customized).toBe(false);
  });
});
