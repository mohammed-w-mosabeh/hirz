# 0060 — Triage of the first CodeQL scan

- **Status:** accepted
- **Date:** 2026-12-05

## Context

Code scanning became available when the repository went public (ADR 0059). The first CodeQL run raised
41 alerts. Each was read against the code.

## Decision

**Fixed (hardening, none exploitable as found):**

- `js/polynomial-redos`, `packages/crypto/src/encoding.ts`: `/=+$/` was quadratic on long runs of `=`.
  Its only caller decodes the operator's master key, but the helper is shared, so padding is now
  stripped by a linear loop. A test covers a 200 000-character input.
- `js/redos`, `isKeePassXml`: the detection regex could backtrack on a crafted file (in the user's own
  browser). Replaced by a linear scan, checked to give the same answer as the old regex on edge cases.
- `js/remote-property-injection`, `packages/importers/src/xml.ts`: attribute maps now have no prototype,
  so names like `__proto__` from a file are plain keys. A test covers it.
- `js/file-system-race`, plugin registry: the size and type checks and the read now use one descriptor
  opened with `O_NOFOLLOW`. `keys.ts`: read-or-ENOENT instead of exists-then-read (the generated key is
  still written with `wx`).

**Dismissed as false positives (reason recorded on each alert):**

- `js/user-controlled-bypass` (auth hook, re-auth, provider and MSP-share routes): the branches select
  _which_ check applies. Every branch authenticates or rejects. API tokens can only reach `user`-policy
  routes that don't need re-auth (`tokenAllows`), which the route-walking tests of ADR 0052 confirm.
- `js/remote-property-injection` in routes and services: keys are constrained by Zod enums, a catalogue
  lookup or an allow-set before use. Fastify also rejects `__proto__` in JSON bodies.
- `js/insufficient-password-hash`: SHA-256 for the audit hash chain and for random 256-bit tokens. It is
  not password hashing. Passwords use Argon2id or never reach the server.
- `js/disabling-certificate-validation`, `egress/tls-probe.ts`: the domain TLS check must complete
  handshakes with invalid or expired certificates in order to report them. It sends no data and runs
  only after the SSRF address checks.
- `js/missing-origin-check`, import worker: a dedicated worker only receives messages from the page that
  created it.
- `js/file-system-race`, offline `restore` command: runs with the server stopped, on the operator's
  own data directory.
- Everything under `test/`, `*.test.ts` and `e2e/`: SHA-1 for Pwned Passwords fixtures, substring
  assertions in tests, temporary files in tests.

## Consequences

The open alert list is empty. New alerts show on pull requests, and a dismissal needs a reason
recorded here or on the alert.
