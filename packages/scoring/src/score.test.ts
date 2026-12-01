import { describe, expect, it } from 'vitest';
import { PILLARS } from '@hirz/shared';
import {
  explain,
  pillarMultipliers,
  planWeek,
  profileWeights,
  riskReduction,
  score,
  type Candidate,
  type ScoredFinding,
} from './score.ts';
import { KINDS, PILLAR_WEIGHTS } from './weights.ts';

const f = (
  id: string,
  kind: ScoredFinding['kind'],
  tier: ScoredFinding['tier'] = 'normal',
  severity?: number,
) => ({
  id,
  kind,
  tier,
  severity: severity ?? KINDS[kind].severity,
});

describe('weights', () => {
  it('everyday pillar weights sum to 100 and every kind maps to a pillar', () => {
    expect(PILLARS.reduce((s, p) => s + PILLAR_WEIGHTS[p], 0)).toBe(100);
    for (const k of Object.values(KINDS)) {
      expect(PILLARS).toContain(k.pillar);
      expect(k.severity).toBeGreaterThan(0);
      expect(k.severity).toBeLessThanOrEqual(1);
    }
    // The four hardening items (ADR 0013) add up to 1.0 per account; ADR 0022 kinds come on top.
    const hardening = [
      'crit_phishing_resistant',
      'crit_recovery_codes',
      'crit_recovery_contact',
      'crit_sms',
    ] as const;
    expect(hardening.reduce((s, k) => s + KINDS[k].severity, 0)).toBeCloseTo(1);
  });
});

describe('score (PLAN §8 formula)', () => {
  it('no data → no score, zero coverage', () => {
    expect(score({ findings: [], caps: {}, profile: 'everyday' })).toMatchObject({
      total: null,
      coverage: 0,
    });
  });

  it('pillar = 100 × (1 − min(1, Σpenalty / cap)); tier multiplies penalty', () => {
    const r = score({ findings: [f('a', 'pw_breached')], caps: { passwords: 4 }, profile: 'everyday' });
    expect(r.total).toBe(75);
    expect(r.coverage).toBe(20);
    const crit = score({
      findings: [f('a', 'pw_breached', 'critical')],
      caps: { passwords: 4 },
      profile: 'everyday',
    });
    expect(crit.total).toBe(25);
    const sat = score({
      findings: [f('a', 'pw_breached', 'critical'), f('b', 'pw_breached', 'critical')],
      caps: { passwords: 4 },
      profile: 'everyday',
    });
    expect(sat.total).toBe(0);
  });

  it('total is the weighted mean over pillars with data', () => {
    const r = score({
      findings: [f('a', 'pw_breached')],
      caps: { passwords: 4, twofa: 2 },
      profile: 'everyday',
    });
    // (0.20 × 75 + 0.15 × 100) / 0.35
    expect(r.total).toBe(85.71);
    expect(r.coverage).toBe(35);
    expect(r.pillars.find((p) => p.pillar === 'checklist')!.score).toBeNull();
  });

  it('threat profiles reweight and renormalise', () => {
    const input = { findings: [f('a', 'crit_sms', 'critical')], caps: { critical: 3, devices: 1 } };
    const every = score({ ...input, profile: 'everyday' });
    const high = score({ ...input, profile: 'high_risk' });
    expect(every.pillars.reduce((s, p) => s + p.weight, 0)).toBeCloseTo(1, 1);
    expect(high.pillars.reduce((s, p) => s + p.weight, 0)).toBeCloseTo(1, 1);
    // Critical pillar = 80; devices = 100. High-risk weighs devices more → higher total here.
    expect(every.total).toBe(83.33); // (25 × 80 + 5 × 100) / 30
    expect(high.total).not.toBe(every.total);
  });

  it('custom multipliers replace the profile multiplier per pillar, then renormalise (ADR 0037)', () => {
    expect(pillarMultipliers('high_risk', { devices: 1 })).toMatchObject({ devices: 1, critical: 1.4 });
    expect(pillarMultipliers('everyday')).toEqual(Object.fromEntries(PILLARS.map((p) => [p, 1])));
    const w = profileWeights('everyday', { devices: 3 });
    expect(PILLARS.reduce((a, p) => a + w[p], 0)).toBeCloseTo(1);
    expect(w.devices).toBeCloseTo(15 / 110);
    const input = { findings: [f('a', 'crit_sms', 'critical')], caps: { critical: 3, devices: 1 } };
    // Same as no override when the override equals the default.
    expect(score({ ...input, profile: 'everyday', pillarMultipliers: { critical: 1 } }).total).toBe(83.33);
    // Devices ×3: (25 × 80 + 15 × 100) / 40 = 87.5
    expect(score({ ...input, profile: 'everyday', pillarMultipliers: { devices: 3 } }).total).toBe(87.5);
  });

  it('explain adds up to the points lost, including a saturated pillar', () => {
    const findings = [
      f('a', 'pw_breached', 'critical'),
      f('b', 'pw_reused', 'critical'),
      f('c', 'twofa_missing', 'high'),
      f('d', 'crit_recovery_codes', 'critical'),
    ];
    const input = { findings, caps: { passwords: 4, twofa: 5, critical: 3 }, profile: 'everyday' as const };
    const lost = [...explain(input).values()].reduce((a, b) => a + b, 0);
    expect(lost).toBeCloseTo(100 - score(input).total!, 1);
    expect(riskReduction(input, 'c')).toBeGreaterThan(0);
    // Fixing one of two findings in a saturated pillar may gain little; never negative.
    expect(riskReduction(input, 'b')).toBeGreaterThanOrEqual(0);
  });
});

describe('planWeek', () => {
  const caps = { passwords: 20, twofa: 10, critical: 6, identity: 4 };
  const cand = (id: string, kind: Candidate['kind'], tier: Candidate['tier'] = 'normal'): Candidate => ({
    ...f(id, kind, tier),
    effortMinutes: KINDS[kind].effortMinutes,
  });

  it('takes ≤ 5, ≤ 2 per kind, and always one critical-account task when there is one', () => {
    const candidates = [
      cand('w1', 'pw_weak', 'high'),
      cand('w2', 'pw_weak', 'high'),
      cand('w3', 'pw_weak', 'high'),
      cand('b1', 'pw_breached', 'high'),
      cand('b2', 'pw_breached', 'high'),
      cand('i1', 'pw_insecure_url', 'high'),
      cand('t1', 'twofa_missing'),
      cand('c1', 'crit_recovery_contact', 'critical'),
    ];
    const input = { findings: candidates, caps, profile: 'everyday' as const };
    const plan = planWeek(input, candidates);
    expect(plan).toHaveLength(5);
    expect(plan.filter((p) => p.kind === 'pw_weak').length).toBeLessThanOrEqual(2);
    expect(plan.some((p) => p.kind === 'crit_recovery_contact')).toBe(true);
    for (const p of plan) expect(p.riskReduction).toBeGreaterThan(0);
    // Deterministic.
    expect(planWeek(input, [...candidates].reverse())).toEqual(plan);
  });

  it('swaps the lowest pick for a critical task that ranked too low to make the cut', () => {
    const candidates = [
      cand('b1', 'pw_breached', 'high'),
      cand('b2', 'pw_breached', 'high'),
      cand('w1', 'pw_weak', 'high'),
      cand('w2', 'pw_weak', 'high'),
      cand('i1', 'pw_insecure_url', 'high'),
      cand('i2', 'pw_insecure_url', 'high'),
      cand('c1', 'crit_recovery_contact', 'critical'),
    ];
    // A huge critical cap makes the critical finding nearly worthless by score.
    const input = {
      findings: candidates,
      caps: { passwords: 12, critical: 3000 },
      profile: 'everyday' as const,
    };
    const plan = planWeek(input, candidates);
    expect(plan).toHaveLength(5);
    expect(plan.at(-1)!.findingId).toBe('c1');
  });

  it('explain gives 0 for findings in pillars without data, and nothing without any data', () => {
    expect(explain({ findings: [f('a', 'pw_weak')], caps: {}, profile: 'everyday' }).size).toBe(0);
    const m = explain({
      findings: [f('a', 'pw_weak'), f('t', 'twofa_missing')],
      caps: { passwords: 2 },
      profile: 'everyday',
    });
    expect(m.get('t')).toBe(0);
    expect(m.get('a')).toBeGreaterThan(0);
  });

  it('counts carried-over tasks against the limits', () => {
    const candidates = [cand('w1', 'pw_weak'), cand('w2', 'pw_weak'), cand('b1', 'pw_breached')];
    const input = { findings: candidates, caps, profile: 'everyday' as const };
    const carried = [
      { kind: 'pw_weak' as const },
      { kind: 'pw_weak' as const },
      { kind: 'twofa_missing' as const },
    ];
    expect(planWeek(input, candidates, carried).map((p) => p.findingId)).toEqual(['b1']);
    expect(planWeek(input, candidates, [...carried, ...carried])).toEqual([]);
  });
});
