# 0005 — Postgres in tests

- **Status:** accepted
- **Date:** 2026-11-25

## Decision

SQLite tests always run. Postgres tests run only when `HIRZ_TEST_PG_URL` is set; CI provides a
`postgres:17` service container; locally use `docker compose -f docker/compose.test.yml up -d`.
No testcontainers/PGlite dependency.
