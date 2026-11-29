# 0018 — Demo mode

- **Status:** accepted
- **Date:** 2026-11-29

## Context

PLAN §2.12 / Phase 1 step 9: `HIRZ_DEMO_MODE=true` serves a public demo with seeded fake data. It is
read-only and resets nightly. A public demo is visited by strangers, so it has to be safe to expose:
no real data, no outbound traffic, nothing a visitor can change or leave behind for the next one.

## Decision

- **Seed** (`apps/server/src/demo/seed.ts`). On boot, demo mode wipes all user data and seeds one
  fictional admin, `demo`. The seed covers two identities (`sam.demo@example.com`, `+15550100123`),
  two invented breaches on `.example` domains, and a vault import of synthetic _derived_ facts (no
  passwords exist anywhere). It also adds edited accounts with an SMS single point of failure,
  checklist answers, current findings including a "service you use was breached", and ten weeks of
  resolved findings, done tasks and score snapshots, so the heatmap, streak and history have data.
  The seed goes through the normal repos and services, so the data has the same shape as real data
  (encrypted under the demo user's DEK, blind indexes, findings engine).
- **Setup is skipped.** The seed sets `meta.setup_complete = true` directly, and
  `isSetupComplete()` honours that flag before the admin/credential check. The demo user has no
  password, passkey or TOTP.
- **Way in:** `POST /api/v1/demo/login` (public, rate-limited) starts a normal session for `demo`.
  Outside demo mode it answers `not_found`. The login page shows "Explore the demo" in place of the
  credential forms.
- **Read-only:** an `onRequest` hook, registered before every other route, rejects any method other
  than GET/HEAD/OPTIONS with `403 demo_read_only`. Only `/demo/login` and `/auth/logout` are
  exempt. One allowlist at the edge beats a per-route check that a future route could forget. In the
  web app, language/theme changes stay on the device (no `PATCH /me`), and a banner says the data is
  fictional and resets nightly.
- **No egress:** demo mode already disables egress (ADR 0009), so providers, notifications and
  update checks can't reach out even if something slipped past the read-only hook.
- **Nightly reset:** a `demo-reset` job is scheduled for 01:00 UTC each day (dedupe key per date),
  and `ensureDemo()` also reseeds on boot when the last seed is older than a day. A reset deletes the
  user rows (cascading), owner-keyed findings, snapshots, channels and the breach catalog, then seeds
  again. Jobs are kept, because the reset itself runs as a job.

## Consequences

- Never point demo mode at a real instance's data directory: boot wipes all users. The self-audit
  page already flags demo mode.
- Background jobs that write (findings re-evaluation, weekly plan on GET) still run server-side.
  The hook only gates HTTP writes from visitors.
- New write endpoints are covered automatically. A new _public_ write that the demo needs has to be
  added to the allowlist on purpose.

## Alternatives considered

- **Per-route `readOnly` flag.** Rejected: fails open when a new route forgets it.
- **Read-only database connection.** Rejected: sessions, audit and the nightly reset need writes,
  and it would also need dialect-specific handling for SQLite and Postgres.
- **Shared demo password.** Rejected: an extra step for visitors, and it would exercise the real
  credential path with a published secret.
