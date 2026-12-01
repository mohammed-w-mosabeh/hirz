# 0037 — Custom profiles and per-item weight overrides

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.5 (P3): "Custom profiles and per-item weight overrides." The three base profiles (ADR 0015)
change which checklist items apply and multiply pillar weights (`PROFILE_MULTIPLIERS`, ADR 0014).
People whose situation sits between profiles, or who have no home network to speak of, want to tune
both without picking a whole different profile.

## Decision

**A custom profile is the user's base profile plus their own adjustments**, not a separate named
profile. `users.threat_profile` stays one of the three; the adjustments live in
`settings_json.profileOverrides`:

- `pillars`: a multiplier per pillar, 0.25–3 in steps of 0.05. It **replaces** the base profile's
  multiplier for that pillar (High-risk devices ×1.6 becomes whatever the user chose); untouched pillars
  keep following the profile, so switching the base still means something. Weights are renormalised as
  before. No zero: a pillar without data is already left out, and an all-zero set would divide by zero.
- `items`: per checklist item, a `weight` (1–5; catalog default essential 3 / optional 2 / advanced 1)
  and/or `applicable` (add an advanced item to Everyday, or drop one that doesn't fit). An item's
  finding severity and the pillar cap use the effective weight, so the checklist pillar stays
  "weighted share of applicable items done".

Setting a value back to its default (or sending `null`) removes the override, so "customised" means a
real difference. Stored values are validated on every read; anything unreadable counts as no
overrides rather than breaking the score.

**Scoring.** `ScoringInput.pillarMultipliers` (optional) feeds `profileWeights`; no override gives
exactly the old numbers, so the golden tests hold.

**API.** `GET /api/v1/profile` (base profile, per pillar: default and effective multiplier, share of the
score), `PUT /api/v1/profile/pillars {pillars: {pillar: n | null}}`,
`DELETE /api/v1/profile/custom` (back to the plain profile), and
`PUT /api/v1/checklist/:itemKey/override {weight?: n | null, applicable?: bool | null}`. The checklist
carries `defaultWeight`, `defaultApplicable`, `overridden` per item and `customized` overall.

**UI.** "Adjust this profile" under the profile picker (Checklist and Settings) with a weight per
pillar and its resulting share; an "Adjust" disclosure on each checklist item.

## Consequences

- Scores of users who customise aren't comparable with the plain profile's; the household score
  averages member scores as they are.
- Overrides go with the rest of `settings_json`: kept on profile switch, cleared by a data purge.
- Instance-wide named profiles (an admin defining "Lawyer" for everyone) are not done; this ADR can be
  extended with a table if that's wanted.
