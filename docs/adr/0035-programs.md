# 0035 — Guided programs

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.5 (P3): "Programs (guided multi-week plans): _Lock down your email in 30 min_, _Password manager
migration_, _Family baseline_, _Journalist/activist hardening_, _Freelancer hygiene_." §10 lists
`GET /programs` and `POST /programs/:key/enroll`; §6 a `programs/` folder for definitions.

## Decision

**Definitions as data.** `data/programs/programs.yaml`: each program has a key, an effort estimate and a
list of weeks of steps. Text is in the i18n catalogs (en + ar). The server validates the file at startup
against the checklist and the list of known checks; a typo fails boot rather than showing a broken step.

**Three step kinds, reusing what Hirz already knows:**

- `checklist` — a checklist item; done when it's done or not applicable, so the ADR 0015 / 0030
  auto-ticks carry over.
- `check` — a named condition evaluated from the user's own data (`PROGRAM_CHECKS`): a critical email
  account, a connected-apps review, a completed recovery drill, a household and a second member, a checked
  device, a broker request, a username identity, an owned domain.
- `manual` — program-only steps the user ticks (choosing a password manager, cleaning browser-saved
  passwords, printing the emergency kit, helping family members, keeping client files out of email).

**Enrolment** (`program_enrollments`: user, program, started_at, completed_at, the manual steps ticked).
Weeks open one at a time from the start date (week = floor(days since start / 7), capped at the last);
locked steps are visible but can't be ticked. When every step is done, `completed_at` is set and stays
set even if a step later slips back (the user did finish it). Leaving deletes the enrolment. Exported and
purged with the user's data.

**No scoring.** Programs don't add findings or points: the checklist items and the facts behind the checks
already count. A program is a route through them.

**API.** `GET /api/v1/programs`, `POST /api/v1/programs/:key/enroll`, `DELETE /api/v1/programs/:key`,
`PUT /api/v1/programs/:key/steps/manual:<ref> {done}` (manual steps only, enrolled only).

## Consequences

- Listing programs runs a findings evaluation to read the checklist; fine at this scale, worth caching if
  the page gets slow.
- "Family baseline" checks only the admin's own household facts; each member's progress is on the Family
  page.
- Completing a program is the hook for achievements (next ADR).
