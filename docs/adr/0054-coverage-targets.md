# 0054 — Coverage targets enforced in CI; DOM tests for the web app

- **Status:** accepted
- **Date:** 2026-12-05

## Context

Overall line coverage stood at about 70%. The server and packages were well covered, but `apps/web` had
only e2e tests, so the browser code that handles secrets (the import worker, its page-side glue, PRF
evaluation, household key upkeep, the Trusted Types policy) had no unit tests. The pre-launch targets:
overall lines ≥ 75%, and branches ≥ 70% for crypto, analysis, importers and the import worker.

## Decision

- **Unit tests for the security-critical web code:**
  - `import.worker.ts`, against the real crypto, analysis and importer packages: no plaintext or
    Client Secret in any result, error or fetch; only 5-hex prefixes to the range endpoint; lock really
    forgets; wrong secrets fail cleanly; HRK seals only to given keys.
  - `vaultClient.ts`: id matching, file transfer, terminate, and PRF with a local challenge.
  - `householdSync.ts`, `push.ts`, `webauthn.ts`, the Trusted Types policy, and session/CSRF bootstrap.
  - `PasswordsPage` driven in a DOM: only wraps and the derived payload reach the API.
- **Extension pages:** popup and options in a DOM. Connecting asks for exactly the server origin;
  disconnecting deletes the token; no HTML is built from data.
- **Schema parity:** `pg.ts` and `sqlite.ts` are compared table by table (columns, nullability, keys,
  indexes, foreign keys with delete behaviour), which also covers ADR 0001's lockstep rule.
- **`happy-dom`** (dev only, pinned) provides the DOM, selected per file with
  `// @vitest-environment happy-dom`. It isn't in any shipped bundle or image.
- **Thresholds in `vitest.config.ts`:** lines 75 globally; branches 70 for
  `packages/{crypto,analysis,importers}/src/**` and `import.worker.ts`. CI runs `pnpm test:coverage`, so
  a drop below them fails the build.

Result: lines 75.6% overall. Branches: crypto 94.4%, analysis 90.9%, importers 89.8%, worker 93.9%.

## Consequences

- New UI pages don't need unit tests to keep CI green while the total stays above 75%, but code that
  touches secrets has a pattern to follow.
- Overall branch coverage (about 64%) is lower, mostly from untested React pages; e2e covers their main
  flows.
