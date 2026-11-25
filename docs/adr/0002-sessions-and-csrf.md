# 0002 — Sessions and CSRF

- **Status:** accepted
- **Date:** 2026-11-25

## Decision

- Session ID: 32 random bytes, base64url, in cookie `hirz_sid` (HttpOnly, SameSite=Lax, Secure when
  `HIRZ_PUBLIC_URL` is https, Path=/). Only `SHA-256(id)` is stored in `sessions`.
- Rotation: new ID on login, re-auth, and privilege change; old row deleted.
- Timeouts: idle 7 days, absolute 30 days (env-configurable). `last_seen_at` is touched at most once a
  minute to limit writes.
- CSRF: synchronizer token (32 random bytes) stored per session, returned by `GET /api/v1/me` and
  `GET /api/v1/auth/csrf`, required in `X-CSRF-Token` on every non-GET/HEAD/OPTIONS request that
  carries a session. Pre-auth state-changing endpoints (setup, login) are protected by an
  `Origin`/`Sec-Fetch-Site` check against `HIRZ_PUBLIC_URL` plus a pre-session CSRF cookie
  (double-submit) since no session exists yet.
- Re-auth: `reauth_at` on the session; sensitive endpoints require it within 5 minutes.

## Alternatives considered

JWTs (no revocation, larger attack surface); `@fastify/session` (stores session object, harder to
hash-at-rest).
