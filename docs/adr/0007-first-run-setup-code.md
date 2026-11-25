# 0007 — First-run setup code

- **Status:** accepted
- **Date:** 2026-11-25

## Context

PLAN §16 P0 has a setup wizard that creates the admin. A fresh instance exposed to the internet
would let whoever reaches it first become admin.

## Decision

While setup is incomplete, the server requires a one-time **setup code** on `POST /setup`. The code is
random (10 chars, unambiguous alphabet), printed to the server log at boot (`docker compose logs hirz`),
and kept in memory only. It can be pinned with the optional `HIRZ_SETUP_TOKEN` env var for automation
(e.g. e2e tests). Once setup completes, the code is discarded and `POST /setup` returns 409.

If the admin was created but never finished adding a credential, `POST /setup` with a valid code
replaces the half-created admin so a closed browser tab can't lock the owner out.

## Consequences

One extra step in the wizard; documented in README quickstart. New env var `HIRZ_SETUP_TOKEN`
(optional, not in PLAN §13).
