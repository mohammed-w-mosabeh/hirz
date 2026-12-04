# 0040 — Personal API tokens

- **Status:** accepted
- **Date:** 2026-12-04

## Context

PLAN §2.13 (P1): "REST API + OpenAPI spec, personal API tokens (scoped)". §9 names `api_tokens` (id,
user_id, name, scopes, token_hash, last_used_at, expires_at) and §10 "sessions & API tokens CRUD" under
`/me`. The table has existed since Phase 0 without routes; ADR 0020 gave the CLI its own device tokens
instead, because a device enrolment also carries a key for the Client Secret. Tokens are still needed for
dashboards and home automation (Homepage, Home Assistant, a cron'd `curl`) that read the score or open
findings, and for simple scripts that add accounts or tick checklist items.

## Decision

**Format and storage.** `hirz_pat_` + 32 random bytes (base64url, 43 characters), shown once at creation.
Only the SHA-256 hash is stored, as for CLI device tokens. It's sent as `Authorization: Bearer …`; there's no
cookie, so no CSRF token, and like CLI device tokens it needs no `Origin` header when the request carries no
cookie (ADR 0002 layer 1), so `curl` works.

**Scopes.** `read` (GET) and `write` (POST, PUT, PATCH, DELETE). A token holds one or both. A request
outside its scopes gets `forbidden`.

**What a token can reach.** `user`-policy routes only, and of those not:

- routes that need a recent re-auth (export, delete, key, member and network management, legacy changes):
  a token never re-authenticates;
- `/api/v1/me/…` (the Client Secret and its wraps, the tokens themselves), `/api/v1/auth/…`,
  `/api/v1/cli/…`, `/api/v1/household/me/box-key` and `/api/v1/household/members/:id/hrk` (key material), and
  `/api/v1/household/assist…` (ADR 0041);
- `/api/v1/legacy…` (contacts' addresses and the owner's note).

Admin, agent, posture and session routes never accept one. One function decides (`tokenAllows`); the
authz matrix test runs it over every registered route, so a new route is classified the moment it exists.

**Lifetime.** Every token expires, after 1–365 days (default 90), and can be revoked at any time. There are
at most 20 per user. `last_used_at` is updated at most once a minute.

**Activity.** Token use doesn't count as activity for the legacy switch (ADR 0039).

**Management.** Created from Settings by a browser session with a recent re-auth; listed and revoked
from Settings. Created and revoked tokens are audited (`token.created`, `token.revoked`). The export lists
them (name, scopes, dates), never hashes. Deleting the account deletes them (cascade).

## Consequences

- A leaked write token can change data a user can change without re-auth, including notification channels,
  until it expires or is revoked. The UI says so and suggests `read` for dashboards.
- The CLI keeps using device tokens (ADR 0020); a personal token can't fetch Client Secret wraps.

## Alternatives considered

- **Fine-grained scopes per area (`findings:read`, `accounts:write`…):** more to choose and to get wrong.
  Two scopes cover the uses we know of; finer ones can be added later without breaking these.
- **Tokens that never expire:** convenient for dashboards, but a forgotten token stays valid forever.
- **Opt-in per route (like `cli: true`):** every new route would need a decision anyway; the denylist plus
  the matrix test makes that decision visible and keeps ordinary data routes usable by default.
