# 0017 — Export, delete-everything, encrypted backups and self-audit

- **Status:** accepted
- **Date:** 2026-11-29

## Context

PLAN Phase 1 step 8:

- §2.12: full JSON export and delete-everything.
- §2.12 "Hirz health": a self-audit page.
- Encrypted backups: scheduled `age`-encrypted snapshots of the DB and config to a local path or
  S3-compatible storage, with a restore command and a restore test job.
- The Phase 1 "done when" requires that a backup + restore round-trip passes.
- §5.3: re-auth is required for export and delete.

## Decision

**Export** (`GET /api/v1/me/export`, re-auth, rate limited, audited as `me.export`):

- One JSON document (`format: hirz-export-v1`) with the user's profile, identities (decrypted), accounts
  (notes decrypted), imports and their derived entries, findings, tasks, checklist answers, score
  history, breach links, and notification channels **without** their secrets.
- Credentials, sessions, Client Secret wraps and other users' data are never included.
- Served as an attachment with `cache-control: no-store`.

**Delete:**

- `POST /api/v1/me/delete-data` (re-auth, typed confirmation) removes everything the user created
  and keeps the login.
- `DELETE /api/v1/me` (re-auth, typed confirmation) removes the account itself. It is refused for the
  **last admin**, because the instance would become unmanageable.
- Rows owned through `owner_id` (no foreign key: findings, notification channels, score snapshots)
  are deleted explicitly. Everything else cascades.
- The append-only audit log keeps its entries, which reference only the opaque user id.

**Backups (SQLite):**

- Configuration:
  - `HIRZ_BACKUP_PASSPHRASE` / `_PASSPHRASE_FILE` (at least 12 characters, scrypt), or
    `HIRZ_BACKUP_RECIPIENT` (`age1…`), optionally with `HIRZ_BACKUP_IDENTITY_FILE` so the server can
    run restore tests.
  - `HIRZ_BACKUP_DIR` (default `$DATA_DIR/backups`) and `HIRZ_BACKUP_KEEP` (default 14).
  - Backups are off unless a passphrase or recipient is set.
- A snapshot is a consistent `better-sqlite3` online backup to a temp file. The file contains
  `HIRZBAK1\n`, then one JSON manifest line (format, created time, app version, migration count, key
  check value, DB size and SHA-256), then the DB bytes. The whole file is encrypted with
  **age-encryption** (FiloSottile's TypeScript age, BSD-3-Clause).
  - Files are named `hirz-<UTC timestamp>.hirzbak.age`, can be decrypted with the standard `age`
    CLI, and are rotated by count.
  - A `backups` table records each run: file, size, SHA-256 of the encrypted file, status, and restore
    test time and result.
- **The master key is not inside the backup.** The backup is safe to store off-site, and restoring
  needs the master key the admin confirmed backing up at setup. The restore test proves the two
  match.
- **Restore test** (monthly job, and admin "test now"): decrypt the latest successful backup, verify
  the manifest and SHA-256, open the DB read-only, check that `PRAGMA integrity_check` returns
  `ok`, and check that the stored key check value verifies against the **running** master key. In
  recipient mode without an identity file, the test reports `not_decryptable` instead of passing.
- **Restore command:**
  - `node apps/server/src/main.ts restore <file>`, run with the server stopped.
  - It runs the same verification, then moves the current DB (and its WAL/SHM files) aside to
    `backups/pre-restore-*.sqlite` and puts the restored file in place.
  - `… backup` makes a snapshot from the command line.
- Jobs: `backup` daily (03:00 UTC), and `restore-test` monthly or after the first backup.

**Self-audit** (`GET /api/v1/admin/self-audit`): a list of checks, each `ok`, `warn`, `fail` or `info`:

- HTTPS public URL
- public vs. local hostname (exposure)
- master key backup confirmed
- master key stored next to the DB
- backups configured, last backup under 2 days old
- last restore test passed within 35 days
- audit chain intact
- demo mode
- providers enabled
- update check (opt-in; not implemented yet)

These are shown on an Admin → Self-audit page.

## Consequences

- **Follow-ups (deviations, tracked):**
  - S3-compatible targets: an upload adapter through egress with SigV4 signing.
  - Postgres backups: the image has no `pg_dump`, so operators run `pg_dump`. The self-audit says
    so.
- New dependency: `age-encryption` (and its `@noble/*` / `@scure/base` dependencies, all MIT or BSD).

## Alternatives considered

- Our own XChaCha20 container: it couldn't be decrypted with standard tools, and PLAN names `age`.
- Putting the master key in the backup: a single secret would then expose everything off-site.
