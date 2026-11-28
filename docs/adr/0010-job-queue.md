# 0010 — Table-backed job queue and scheduler

- **Status:** accepted
- **Date:** 2026-11-28

## Context

PLAN §4 asks for a DB-backed queue plus an in-process cron scheduler (custom queue on SQLite,
`graphile-worker` on Postgres) behind one interface, with no Redis. PLAN §11 says every job is
idempotent, retried with exponential backoff, has a dead letter the admin can see, and is safe to run
concurrently. Phase 1 needs `breach-catalog-sync` (daily) and `breach-check` (daily per monitored identity).

## Decision

- One `jobs` table for both dialects: `kind`, optional unique `dedupe_key`, `payload` (JSON, **no
  secrets or plaintext identifiers**, only row ids), `run_at`, `status` (`queued|running|done|dead`),
  `attempts`, `max_attempts`, `last_error` (a short code), `locked_at`, `locked_by`, timestamps.
- **Claim** = a compare-and-set `UPDATE … WHERE id = ? AND status = 'queued'` on the oldest due row. Only
  one worker can win, so several processes (or a separate worker process later) are safe. Jobs stuck in
  `running` for longer than the lease (10 min) go back to `queued`.
- **Retry:** a failed job is re-queued at `now + 30 s × 2^attempts` (cap 6 h), or at the provider's
  `Retry-After` when the handler gives one. After `max_attempts` (default 5) it becomes `dead`.
  Admins can list jobs and retry dead ones (`GET /admin/jobs`, `POST /admin/jobs/:id/retry`).
- **Scheduler:** a tick each minute enqueues recurring work with a period-bucketed dedupe key (e.g.
  `breach-catalog-sync:2026-11-28`). The unique key makes enqueueing idempotent across restarts and
  processes. Per-identity checks get a deterministic offset within the day (hash of the id), which spreads
  provider load without random state.
- The worker runs jobs one at a time by default. Provider rate limits are enforced in the adapters.
- `done` rows older than 30 days are purged by the existing hourly cleanup.

## Consequences

- No `graphile-worker` yet. The `JobQueue` interface is small enough to back with it later on Postgres
  if throughput needs it. On a Pi, the table queue is enough for daily jobs.
- Minute-level scheduling granularity, which is fine for daily or weekly jobs.

## Alternatives considered

- `graphile-worker` now: Postgres only, so we'd still need the SQLite queue. Two implementations up front.
- `node-cron` / `croner`: adds a dependency for what a one-minute tick and bucketed keys already do.
