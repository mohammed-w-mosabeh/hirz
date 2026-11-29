# 0014 — Findings engine, scoring and weekly planner

- **Status:** accepted
- **Date:** 2026-11-29

## Context

PLAN §8 and Phase 1 step 5: findings derived from facts, a deterministic 0–100 score in which every
point traces back to a finding, an explanation of the score, a weekly plan of at most 5 tasks, score
history, a year-long activity heatmap and streaks. Layout (PLAN §6): `packages/findings` (rules:
facts → findings) and `packages/scoring` (pure scoring and planner, weights in `weights.ts`).

Facts change in three ways: imports (new `vault_entries` ids on every import), user edits (accounts,
breach status) and dataset or catalog syncs.

## Decision

**Packages.** `@hirz/scoring` holds the weights (pillar weights, profile multipliers, tier
multipliers, per-kind severity and effort, 2FA strength factors, breach data-class severities), plus
`score`, `explain`, `riskReduction` and `planWeek`. `@hirz/findings` turns a `Facts` snapshot into
derived findings and pillar scopes. It depends on `@hirz/scoring` for the weights. Both are pure and
have no I/O.

**Finding kinds (P1).**

| Pillar    | Kind                                                                                                                             | Subject              | Severity                      |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------- |
| passwords | `pw_breached`, `pw_changed_since_breach`, `pw_reused`, `pw_weak`, `pw_insecure_url`, `pw_stale`                                  | account (else entry) | fixed per kind                |
| twofa     | `twofa_missing` (site supports 2FA, or critical, and no method)                                                                  | account              | 1.0                           |
| twofa     | `twofa_weak` (best factor < 0.8)                                                                                                 | account              | 1 − strength factor           |
| twofa     | `passkey_unused` (site supports passkeys)                                                                                        | account              | fixed                         |
| critical  | `crit_phishing_resistant`, `crit_recovery_codes`, `crit_recovery_contact`, `crit_sms` (ADR 0013 checklist items in state `todo`) | account              | fixed; the four add up to 1.0 |
| identity  | `breach_unresolved` (identity breach open or acknowledged)                                                                       | identity_breach      | highest data-class severity   |
| identity  | `service_breached` (event, ADR 0011)                                                                                             | account + breach     | fixed                         |

Password findings use the **account** as their subject, which stays stable across imports, so a
re-import doesn't churn findings. Entries without a domain fall back to the entry id.

**Lifecycle.** Findings are unique per `(owner, kind, subject_type, subject_id)`. `evaluate(user)`
runs under a per-user lock:

- **New** derived finding: insert it as `open`.
- **Still present:** update `last_seen`, severity and details. An auto-resolved finding reopens.
- **Absent:** open and snoozed findings become `resolved` with `resolved_by = auto`.
- **User-resolved, but the facts still produce it:** it stays resolved unless its facts are newer
  than the resolution (`facts_at`: the import time for password kinds, `updated_at` for account
  kinds). So "mark as fixed" sticks until a re-import or an edit says otherwise.
- **Ignored:** stays ignored and never counts.
- **Snoozed:** counts in the score but not in the plan, and goes back to `open` after `snoozed_until`.
- `breach_unresolved` mirrors the identity-breach link status. Resolving the finding resolves the
  link.
- `service_breached` is inserted by the catalog matcher and is never auto-resolved, except when its
  account is gone.

Evaluation runs on the reads that depend on it (score, findings, week), after imports, and in the
nightly `score-snapshot` job. Each run upserts today's `score_snapshots` row for the user.

**Scoring** follows PLAN §8 exactly: `penalty = severity × tier_multiplier`, and
`pillar = 100 × (1 − min(1, Σ penalty / cap))`. The total is the weighted mean over pillars that have
data, and coverage is the share of total weight that has data. Profile multipliers are applied to the
weights before normalising. Caps:

- passwords: Σ tier multiplier over merged entries
- twofa: Σ tier over accounts in scope (2FA known to be supported, critical, or with any method declared)
- critical: 3 per active critical account
- identity: 2 per monitored email identity, plus the tier of each account with an open `service_breached`

Snoozed findings count; resolved and ignored ones don't. Checklist, network and devices have no data
until their steps land.

**Explain:** points lost per finding = `weight share × 100 × penalty / cap`. When a pillar is
saturated, contributions are scaled down so they add up to the points actually lost.

**Planner:** each open, non-snoozed finding not already tasked is a candidate. `risk_reduction` =
the score with the finding removed minus the score now (exact re-score). Candidates are sorted by
`risk_reduction / effort` (ties broken by severity, then id). The week takes at most 5 tasks,
counting tasks rolled over from earlier weeks. At most 2 tasks per kind. At least one
critical-pillar task whenever a critical candidate exists: it replaces the lowest-ranked
non-critical pick. Effort comes from `weights.ts`, or the breach's playbook for
`breach_unresolved`.

**Tasks** (`tasks`): week = the Monday of the week in the **user's timezone** (`YYYY-MM-DD`). Each week is
generated once, on first read. Open tasks from earlier weeks roll over while their finding is still
open. A task whose finding got resolved is marked `done`. Marking a task done resolves its finding
(`resolved_by = user`). Skipping doesn't. `risk_reduction` is stored as integer hundredths of a
point, and severities as thousandths, so neither dialect stores floats.

**Streak:** consecutive weeks with at least one completed task, counting back from this week (or
from last week if nothing is done yet this week). **Heatmap:** completed tasks plus findings resolved
(by the user or automatically) per local day.

## Consequences

- Scores are reproducible from the stored findings and scopes. Golden tests pin the numbers.
- Re-scoring every candidate costs O(F²) per plan. That's fine for thousands of findings, and plans
  are generated once a week.
- The household score (Phase 2) reuses `owner_type = household`.

## Alternatives considered

- Findings computed only at read time (no table): there would be no status, snooze, history or heatmap.
- Floating-point columns: dialect differences in rounding. Integers in fixed units avoid them.
- Entry-level subjects: every import would resolve and reopen every password finding.
