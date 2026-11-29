import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DerivedEntry, Finding, FindingList, Score, ScoreExplain, Week } from '@hirz/shared';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Findings lifecycle, score, weekly plan, history and activity (ADR 0014). No network. */

const WRAP = { kind: 'passphrase', credentialId: null, salt: 'A'.repeat(22), wrapped: 'B'.repeat(80) };
const DAY = 86_400_000;

let h: Harness;
let c: Client;
let userId: string;
beforeEach(async () => {
  h = await makeHarness();
  ({ c, userId } = await completeSetup(h));
  await c.post('/api/v1/me/client-secret/wraps', WRAP);
});
afterEach(async () => h.close());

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
async function importEntries(entries: DerivedEntry[], sourceType = 'chromium') {
  const res = await c.post('/api/v1/imports', { sourceType, via: 'web', entries, skipped: 0 });
  expect(res.statusCode, res.body).toBe(200);
}
const findings = async (q = '') => ((await c.get(`/api/v1/findings${q}`)).json() as FindingList).findings;
const find = async (kind: string, domain?: string) =>
  (await findings()).find((f) => f.kind === kind && (!domain || f.subject.domain === domain))!;
const user = async () => (await h.ctx.users.byId(userId))!;
const R = 'r'.repeat(16);

describe('findings from facts', () => {
  it('derives password and 2FA findings, scores them and explains every point', async () => {
    await importEntries([
      entry({ domain: 'shop.test', strength: 1, pwnedCount: 5, reuseGroup: R }),
      entry({ domain: 'news.test', reuseGroup: R, urlInsecure: true }),
      entry({ domain: 'gmail.com', usernameBidx: 'v'.repeat(16) }),
    ]);
    const list = await findings();
    const kinds = list.map((f) => `${f.kind}:${f.subject.domain}`).sort();
    expect(kinds).toEqual(
      expect.arrayContaining([
        'pw_breached:shop.test',
        'pw_weak:shop.test',
        'pw_reused:shop.test',
        'pw_reused:news.test',
        'pw_insecure_url:news.test',
        // gmail.com is suggested critical: no 2FA + every hardening item to do.
        'twofa_missing:gmail.com',
        'crit_phishing_resistant:gmail.com',
      ]),
    );
    // Sorted by impact; details carry no personal text.
    expect(list[0]!.pointsLost).toBeGreaterThanOrEqual(list.at(-1)!.pointsLost);
    expect(JSON.stringify(list.map((f) => f.details))).not.toMatch(/shop|news|gmail/);

    const s = (await c.get('/api/v1/score')).json() as Score;
    expect(s.total).toBeGreaterThan(0);
    expect(s.total).toBeLessThan(100);
    expect(s.coverage).toBe(60); // critical + passwords + twofa
    const ex = (await c.get('/api/v1/score/explain')).json() as ScoreExplain;
    const lost = ex.contributions.reduce((a, b) => a + b.pointsLost, 0);
    expect(lost).toBeCloseTo(100 - s.total!, 0);

    const hist = (await c.get('/api/v1/score/history?days=30')).json();
    expect(hist.points).toHaveLength(1);
    expect(hist.points[0].total).toBe(s.total);
  });

  it('lifecycle: user resolution sticks until newer facts; fixes auto-resolve; ignore and snooze', async () => {
    await importEntries([
      entry({ domain: 'a.test', strength: 1 }),
      entry({ domain: 'b.test', usernameBidx: 'w'.repeat(16), urlInsecure: true }),
    ]);
    const weak = await find('pw_weak', 'a.test');
    const before = ((await c.get('/api/v1/score')).json() as Score).total!;
    expect((await c.patch(`/api/v1/findings/${weak.id}`, { action: 'resolve' })).json()).toMatchObject({
      status: 'resolved',
      pointsLost: 0,
    });
    expect(((await c.get('/api/v1/score')).json() as Score).total!).toBeGreaterThan(before);
    expect((await findings()).find((f) => f.id === weak.id)!.status).toBe('resolved');

    // A newer import still shows a weak password → reopened (same finding, account subject).
    await new Promise((r) => setTimeout(r, 5));
    await importEntries([
      entry({ domain: 'a.test', strength: 1 }),
      entry({ domain: 'b.test', usernameBidx: 'w'.repeat(16), urlInsecure: true }),
    ]);
    expect((await findings()).find((f) => f.id === weak.id)!.status).toBe('open');

    // Fixed in the next import → resolved automatically.
    await importEntries([
      entry({ domain: 'a.test', strength: 4 }),
      entry({ domain: 'b.test', usernameBidx: 'w'.repeat(16), urlInsecure: true }),
    ]);
    expect((await findings()).find((f) => f.id === weak.id)!.status).toBe('resolved');

    const insecure = await find('pw_insecure_url');
    expect((await c.patch(`/api/v1/findings/${insecure.id}`, { action: 'ignore' })).json().pointsLost).toBe(
      0,
    );
    expect(
      (await c.patch(`/api/v1/findings/${insecure.id}`, { action: 'snooze', days: 7 })).json(),
    ).toMatchObject({
      status: 'snoozed',
    });
    expect(
      (await c.patch(`/api/v1/findings/${insecure.id}`, { action: 'snooze', days: 0 })).json().code,
    ).toBe('validation');
    // Snooze expiry brings it back.
    h.ctx.h
      .sqlite!.client.prepare('UPDATE findings SET snoozed_until = ? WHERE id = ?')
      .run(Date.now() - 1, insecure.id);
    expect((await findings()).find((f) => f.id === insecure.id)!.status).toBe('open');
  });

  it('breach findings mirror the identity-breach link', async () => {
    const idn = (await c.post('/api/v1/identities', { type: 'email', value: 'me@example.test' })).json();
    const ids = await h.ctx.breaches.resolveNames(['Leaky'], 'hibp');
    await h.ctx.identities.linkBreaches(idn.id, ids, 'hibp_account');
    const f = await find('breach_unresolved');
    expect(f.subject.label).toBe('Leaky');
    expect(f.pillar).toBe('identity');
    await c.patch(`/api/v1/findings/${f.id}`, { action: 'resolve' });
    const links = (await c.get('/api/v1/breaches')).json().breaches;
    expect(links[0].status).toBe('resolved');
    await c.patch(`/api/v1/identity-breaches/${links[0].id}`, { status: 'open' });
    expect((await findings()).find((x) => x.id === f.id)!.status).toBe('open');
  });

  it('service-breached matches become identity findings until the account goes', async () => {
    const acc = (await c.post('/api/v1/accounts', { domain: 'breached.test', tier: 'high' })).json();
    await h.ctx.findingsService.recordServiceBreached(
      [{ userId, accountId: acc.id, breachId: 'hibp:Breached' }],
      [{ id: 'hibp:Breached', name: 'Breached', domain: 'breached.test', flags: {} }],
    );
    const f = await find('service_breached');
    expect(f).toMatchObject({
      pillar: 'identity',
      tier: 'high',
      subject: { accountId: acc.id, label: 'breached.test' },
    });
    expect(f.details).toEqual({ breach: 'Breached' });
    expect(
      ((await c.get('/api/v1/score')).json() as Score).pillars.find((p) => p.pillar === 'identity')!.score,
    ).toBe(
      20, // penalty 0.8 × 2 (high) over cap 2
    );
    await c.req('DELETE', `/api/v1/accounts/${acc.id}`);
    expect((await findings()).find((x) => x.id === f.id)!.status).toBe('resolved');
  });

  it('other users’ findings are not reachable', async () => {
    const other = await h.ctx.findingsService.recordServiceBreached([], []);
    expect(other).toEqual([]);
    await importEntries([entry({ strength: 0 })]);
    const f = await find('pw_weak');
    h.ctx.h.sqlite!.client.prepare("UPDATE findings SET owner_id = 'usr_other' WHERE id = ?").run(f.id);
    expect((await c.patch(`/api/v1/findings/${f.id}`, { action: 'resolve' })).json().code).toBe('not_found');
  });
});

describe('weekly plan', () => {
  async function seed() {
    await importEntries([
      ...['a', 'b', 'c', 'd'].map((d, i) =>
        entry({ domain: `${d}.test`, usernameBidx: String(i).repeat(16), strength: 1 }),
      ),
      entry({ domain: 'e.test', usernameBidx: 'e'.repeat(16), pwnedCount: 9 }),
      entry({ domain: 'gmail.com', usernameBidx: 'g'.repeat(16) }),
    ]);
  }

  it('≤ 5 tasks, ≤ 2 per kind, one critical task; stable; done resolves the finding and feeds streak + heatmap', async () => {
    await seed();
    const w = (await c.get('/api/v1/tasks/week')).json() as Week;
    expect(w.tasks.length).toBe(5);
    expect(w.tasks.filter((t) => t.finding.kind === 'pw_weak').length).toBeLessThanOrEqual(2);
    expect(w.tasks.some((t) => t.finding.pillar === 'critical')).toBe(true);
    for (const t of w.tasks) {
      expect(t.riskReduction).toBeGreaterThan(0);
      expect(t.effortMinutes).toBeGreaterThan(0);
    }
    expect(w.streak).toBe(0);
    expect(((await c.get('/api/v1/tasks/week')).json() as Week).tasks.map((t) => t.id)).toEqual(
      w.tasks.map((t) => t.id),
    );

    const t = w.tasks[0]!;
    const done = (await c.patch(`/api/v1/tasks/${t.id}`, { status: 'done' })).json();
    expect(done).toMatchObject({ status: 'done', finding: { status: 'resolved' } });
    const act = (await c.get('/api/v1/activity?days=7')).json();
    expect(act.days).toHaveLength(7);
    expect(act.days.at(-1).count).toBe(1);
    expect(act.streak).toBe(1);
    // Undoing reopens the user-resolved finding.
    expect((await c.patch(`/api/v1/tasks/${t.id}`, { status: 'open' })).json().finding.status).toBe('open');
  });

  it('rolls unfinished tasks into next week and completes tasks fixed by a re-import', async () => {
    await seed();
    const u = await user();
    const w1 = await h.ctx.weekService.week(u);
    const weakTask = w1.tasks.find((t) => t.finding.kind === 'pw_weak')!;
    await c.patch(`/api/v1/tasks/${w1.tasks.find((t) => t.id !== weakTask.id)!.id}`, { status: 'skipped' });
    const w2 = await h.ctx.weekService.week(u, Date.now() + 7 * DAY);
    expect(w2.weekStart).not.toBe(w1.weekStart);
    const rolled = w2.tasks.filter((t) => t.rolledOver);
    expect(rolled.length).toBe(w1.tasks.length - 1);
    expect(w2.tasks.length).toBeLessThanOrEqual(5);

    // Fix the weak password behind a task in a later import: its task completes by itself.
    const domain = weakTask.finding.subject.domain!;
    const idx = ['a', 'b', 'c', 'd'].indexOf(domain[0]!);
    await importEntries([entry({ domain, usernameBidx: String(idx).repeat(16), strength: 4 })], 'firefox');
    await importEntries([
      ...['a', 'b', 'c', 'd'].map((d, i) =>
        entry({ domain: `${d}.test`, usernameBidx: String(i).repeat(16), strength: d === domain[0] ? 4 : 1 }),
      ),
      entry({ domain: 'e.test', usernameBidx: 'e'.repeat(16), pwnedCount: 9 }),
      entry({ domain: 'gmail.com', usernameBidx: 'g'.repeat(16) }),
    ]);
    const w3 = await h.ctx.weekService.week(u, Date.now() + 7 * DAY);
    expect(w3.tasks.find((t) => t.id === weakTask.id)).toMatchObject({ status: 'done' });
  });

  it('the nightly job snapshots every user', async () => {
    await seed();
    const plan = (await Promise.all(h.ctx.findingsService.schedules.map((s) => s(Date.now())))).flat();
    expect(plan.map((p) => p.kind)).toEqual(['score-snapshot']);
    await h.ctx.findingsService.handlers['score-snapshot']!({} as never);
    const n = h.ctx.h.sqlite!.client.prepare('SELECT count(*) n FROM score_snapshots').get() as { n: number };
    expect(n.n).toBe(1);
  });
});

/** Keep `Finding` imported for the type-level check of the API shape. */
export type _F = Finding;
