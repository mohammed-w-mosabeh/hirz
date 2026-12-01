import { PILLARS, type FindingKind, type Pillar, type ThreatProfile, type Tier } from '@hirz/shared';
import {
  KINDS,
  MAX_TASKS_PER_KIND,
  MAX_WEEKLY_TASKS,
  PILLAR_WEIGHTS,
  PROFILE_MULTIPLIERS,
  TIER_MULTIPLIER,
} from './weights.ts';

/** Pure, deterministic scoring (PLAN §8, ADR 0014). */

export interface ScoredFinding {
  id: string;
  kind: FindingKind;
  severity: number;
  tier: Tier;
}

export interface ScoringInput {
  /** Findings that count: open and snoozed. */
  findings: readonly ScoredFinding[];
  /** Per-pillar cap (normaliser). 0 or missing = no data for that pillar. */
  caps: Partial<Record<Pillar, number>>;
  profile: ThreatProfile;
  /** The user's own multipliers (custom profile, ADR 0037); each replaces the profile's for that pillar. */
  pillarMultipliers?: Partial<Record<Pillar, number>>;
}

export interface PillarResult {
  pillar: Pillar;
  weight: number;
  score: number | null;
  penalty: number;
  cap: number;
}

export interface ScoreResult {
  total: number | null;
  coverage: number;
  pillars: PillarResult[];
}

export const penaltyOf = (f: Pick<ScoredFinding, 'severity' | 'tier'>): number =>
  f.severity * TIER_MULTIPLIER[f.tier];

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The multiplier each pillar gets: the user's own, else the profile's, else 1. */
export function pillarMultipliers(
  profile: ThreatProfile,
  overrides: Partial<Record<Pillar, number>> = {},
): Record<Pillar, number> {
  const m = PROFILE_MULTIPLIERS[profile];
  return Object.fromEntries(PILLARS.map((p) => [p, overrides[p] ?? m[p] ?? 1])) as Record<Pillar, number>;
}

/** Pillar weights after multipliers, renormalised to sum to 1. */
export function profileWeights(
  profile: ThreatProfile,
  overrides: Partial<Record<Pillar, number>> = {},
): Record<Pillar, number> {
  const m = pillarMultipliers(profile, overrides);
  const raw = Object.fromEntries(PILLARS.map((p) => [p, PILLAR_WEIGHTS[p] * m[p]])) as Record<Pillar, number>;
  const sum = PILLARS.reduce((a, p) => a + raw[p], 0);
  return Object.fromEntries(PILLARS.map((p) => [p, raw[p] / sum])) as Record<Pillar, number>;
}

/** Unrounded score; `score` rounds for display. */
function compute(input: ScoringInput) {
  const weights = profileWeights(input.profile, input.pillarMultipliers);
  const penalties = Object.fromEntries(PILLARS.map((p) => [p, 0])) as Record<Pillar, number>;
  for (const f of input.findings) penalties[KINDS[f.kind].pillar] += penaltyOf(f);
  let weighted = 0;
  let withData = 0;
  const pillars = PILLARS.map((pillar) => {
    const cap = input.caps[pillar] ?? 0;
    if (cap <= 0) return { pillar, weight: weights[pillar], score: null, penalty: penalties[pillar], cap: 0 };
    const score = 100 * (1 - Math.min(1, penalties[pillar] / cap));
    weighted += weights[pillar] * score;
    withData += weights[pillar];
    return { pillar, weight: weights[pillar], score, penalty: penalties[pillar], cap };
  });
  return { total: withData > 0 ? weighted / withData : null, coverage: withData, pillars, weights, withData };
}

export function score(input: ScoringInput): ScoreResult {
  const r = compute(input);
  return {
    total: r.total === null ? null : round2(r.total),
    coverage: round2(r.coverage * 100),
    pillars: r.pillars.map((p) => ({
      ...p,
      weight: round2(p.weight),
      score: p.score === null ? null : round2(p.score),
      penalty: round2(p.penalty),
      cap: round2(p.cap),
    })),
  };
}

/**
 * Points of the total each finding costs. Within a pillar, shares are proportional to penalty; a
 * saturated pillar scales them so they add up to the points actually lost.
 */
export function explain(input: ScoringInput): Map<string, number> {
  const r = compute(input);
  const out = new Map<string, number>();
  if (r.withData === 0) return out;
  const byPillar = new Map(r.pillars.map((p) => [p.pillar, p]));
  for (const f of input.findings) {
    const p = byPillar.get(KINDS[f.kind].pillar)!;
    if (p.score === null || p.penalty === 0) {
      out.set(f.id, 0);
      continue;
    }
    const pillarLost = 100 - p.score; // points lost inside the pillar
    const share = penaltyOf(f) / p.penalty;
    out.set(f.id, round2((p.weight / r.withData) * pillarLost * share));
  }
  return out;
}

/** Total score gain if this finding were fixed (exact re-score). */
export function riskReduction(input: ScoringInput, findingId: string): number {
  const before = compute(input).total ?? 0;
  const after = compute({ ...input, findings: input.findings.filter((f) => f.id !== findingId) }).total ?? 0;
  return round2(after - before);
}

export interface Candidate extends ScoredFinding {
  effortMinutes: number;
}
export interface PlannedTask {
  findingId: string;
  kind: FindingKind;
  effortMinutes: number;
  riskReduction: number;
}

/**
 * Weekly plan (PLAN §8): rank by risk reduction per minute; ≤ `MAX_WEEKLY_TASKS` including tasks
 * already carried over; ≤ 2 per kind; at least one critical-account task when one exists.
 */
export function planWeek(
  input: ScoringInput,
  candidates: readonly Candidate[],
  carried: readonly { kind: FindingKind }[] = [],
): PlannedTask[] {
  const slots = Math.max(0, MAX_WEEKLY_TASKS - carried.length);
  if (slots === 0) return [];
  const ranked = candidates
    .map((c) => ({
      findingId: c.id,
      kind: c.kind,
      effortMinutes: c.effortMinutes,
      riskReduction: riskReduction(input, c.id),
      severity: c.severity,
    }))
    .filter((c) => c.riskReduction > 0)
    .sort(
      (a, b) =>
        b.riskReduction / b.effortMinutes - a.riskReduction / a.effortMinutes ||
        b.severity - a.severity ||
        a.findingId.localeCompare(b.findingId),
    );
  const perKind = new Map<FindingKind, number>();
  for (const c of carried) perKind.set(c.kind, (perKind.get(c.kind) ?? 0) + 1);
  const picks: typeof ranked = [];
  for (const c of ranked) {
    if (picks.length >= slots) break;
    if ((perKind.get(c.kind) ?? 0) >= MAX_TASKS_PER_KIND) continue;
    perKind.set(c.kind, (perKind.get(c.kind) ?? 0) + 1);
    picks.push(c);
  }
  const isCritical = (k: FindingKind) => KINDS[k].pillar === 'critical';
  const hasCritical = picks.some((p) => isCritical(p.kind)) || carried.some((c) => isCritical(c.kind));
  const bestCritical = ranked.find((c) => isCritical(c.kind) && !picks.includes(c));
  if (!hasCritical && bestCritical) {
    const victim = picks.findLastIndex((p) => !isCritical(p.kind));
    if (victim >= 0) picks.splice(victim, 1);
    if (picks.length < slots) picks.push(bestCritical);
  }
  return picks.map(({ severity: _s, ...p }) => p);
}
