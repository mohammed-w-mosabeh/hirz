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
  carries a session. Every state-changing request (including pre-auth setup/login, where no session
  exists yet) must also carry an `Origin` header equal to the origin of `HIRZ_PUBLIC_URL`, and a JSON
  body (`application/json`, which cross-site forms cannot send without a CORS preflight that Hirz never
  grants). A double-submit cookie was considered for pre-auth requests and dropped as redundant with
  the strict Origin check.
- WebAuthn challenges live in `auth_challenges` (5-minute TTL, single use), referenced by an
  HttpOnly `hirz_chal` cookie, so the server stays stateless across restarts.
- Re-auth: `reauth_at` on the session; sensitive endpoints require it within 5 minutes.

## Alternatives considered

JWTs (no revocation, larger attack surface); `@fastify/session` (stores session object, harder to
hash-at-rest).
