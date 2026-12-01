# 0036 — Achievements

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.4 (P3): "Achievements/badges (opt-out)." §7 lists an `achievements` table (user_id, key,
earned_at). ADR 0035 left program completion as the hook.

## Decision

**A fixed set of 14 badges** (`ACHIEVEMENTS` in `@hirz/shared`), each a rule over the user's own data
(`earned()` in `achievements/service.ts`, pure and unit-tested):

- first import; no reused passwords (needs an import); 2FA on every critical account; phishing-resistant
  sign-in on every critical account; recovery ready (no open recovery-codes / recovery-contact findings);
- first recovery drill; a checked device; a broker request; a household with a second member;
- Hirz Score ≥ 70 and ≥ 90; a 4-week streak; first program; every program.

"Nothing left to fix" badges need the data behind them: no reuse badge without an import, no
critical-account badge without a critical account, so an empty account earns nothing. Open and snoozed
findings block a badge; resolved and ignored ones don't, matching what the score counts.

**Earned once.** A row (user, key, earned_at) is inserted with `ON CONFLICT DO NOTHING`; a badge stays
earned if the condition later slips, like program completion. Badges are checked when the page is read,
nightly at 02:30 UTC (after the score snapshot, so the date is the day it was reached even without a
visit), and on program completion (a cheap read of the enrolment table).

**Opt-out**, as a user setting (`settings_json.achievements = false`). While off, nothing new is awarded
and the page shows only the toggle; earned rows are kept, so turning it back on shows them again (and the
next check awards anything reached meanwhile, dated then).

**No scoring, no notifications.** Badges are a reward, not a signal; they don't change the score or send
alerts.

**API.** `GET /api/v1/achievements`, `PUT /api/v1/achievements/settings {enabled}`. Exported and purged with
the user's data.

## Consequences

- Reading the page runs a findings evaluation; same cost as the programs page.
- New badges are added in code with en + ar strings; a removed key would leave orphan rows that the API
  ignores (the list is built from `ACHIEVEMENTS`).
