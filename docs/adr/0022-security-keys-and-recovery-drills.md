# 0022 — Security key inventory and recovery fire drills

- **Status:** accepted
- **Date:** 2026-11-30

## Context

PLAN §2.3 (P2) asks for two things.

- **Security key and passkey inventory:** physical keys (YubiKey, Titan…) and passkey providers (iCloud
  Keychain, Google Password Manager, Bitwarden, 1Password…), which accounts each one is enrolled on, and
  a finding when a critical account has a single key and no backup.
- **Recovery fire drill:** every 3–6 months (configurable), a guided drill for each critical account.
  Are the recovery codes still where you noted and still valid? Are the recovery email and phone still
  yours? Does the backup key work? A stale or failed drill is a finding.

PLAN §9 sketches `security_keys`, `key_enrollments` and `recovery_drills`. PLAN §10 lists "security keys
CRUD + enrollments", `GET /drills` and `POST /drills/:id/complete`. PLAN §11 lists a daily
`drill-scheduler` job.

## Decision

### Security keys (step 2.4a)

**Table `security_keys`:** `id`, `user_id`, `kind` (`hardware` | `passkey_provider`), `label` (≤ 80,
plain, shown in findings like an account label), `model` (≤ 80, e.g. "YubiKey 5C NFC" or "iCloud
Keychain"; the UI suggests common ones), `location_enc` (where the key is kept, encrypted under the
user's DEK with AAD `security_keys|location_enc|<id>`, like an account's recovery-codes location in
ADR 0013), `added_at`, `updated_at`. At most 50 keys per user.

**Table `key_enrollments`:** `(key_id, account_id)` primary key, with `user_id`. Both foreign keys
cascade. Both the key and the account must belong to the caller. Enrollments are set per key with
`PUT /security-keys/:id/accounts` (the full list of account ids). When a household admin reassigns a
shared account (ADR 0019), its enrollments are dropped, because the new owner doesn't own the old
owner's keys.

**Effective methods.** An enrolled `hardware` key adds `hardware_key` and an enrolled
`passkey_provider` adds `passkey` to the account's effective methods (ADR 0013: declared ∪ vault ∪
keys). Enrolling a key on a critical account therefore completes its "phishing-resistant 2FA" item.

**Finding `crit_single_key`** (critical pillar, severity 0.25, account subject). An active critical
account where exactly one key is enrolled and there is **no other way back in**: no second key, no
stored recovery codes, and no TOTP or push method. Losing or breaking that one key would lock the user
out. Fix: enrol a second key, or store recovery codes offline. The details hold no labels; the UI joins
the key at read time.

**API:** `GET/POST /security-keys`, `PATCH/DELETE /security-keys/:id`, `PUT /security-keys/:id/accounts`.
Every route is `user` policy and scoped to the caller. Each change is written to the audit log
(ids only).

### Recovery drills (step 2.4b)

**Table `recovery_drills`:** `id`, `user_id`, `account_id` (cascade), `due_at`, `completed_at`,
`result` JSON, `created_at`. An account has at most one **pending** drill (`completed_at` null).

**What a drill checks.** The items are computed from the account when the drill is read:

| Item         | Applies when                     | Question                                                       |
| ------------ | -------------------------------- | -------------------------------------------------------------- |
| `codes`      | recovery codes stored            | Are the codes still where you noted, and unused?               |
| `contact`    | a recovery email or phone is set | Can you still receive mail or SMS at that address or number?   |
| `backup_key` | at least one key is enrolled     | Did you sign in with each enrolled key (or the backup) lately? |

Each answer is `ok`, `failed` or `skipped`. A drill needs an answer for every applicable item and at
least one item that isn't `skipped`. Any `failed` makes the drill **failed**. `result` stores
`{ items: { codes?: …, contact?: …, backup_key?: … } }`: answers only, no free text.

**Schedule.** `ensureDrills(user)` is idempotent and runs from the daily `drill-scheduler` job, from
`GET /drills`, and before findings are evaluated. For every active critical account with at least one
applicable item and no pending drill, it creates one. `due_at` is the last completed drill plus the
interval, or **now** when the account has never been drilled. Pending drills of accounts that are no
longer critical, or no longer have anything to check, are deleted. Completing a drill stamps the
account's `last_reviewed_at` and creates the next pending drill right away.

The interval is a user setting, `settingsJson.drillMonths`, from 3 to 12 months (default 6).
`PUT /drills/settings` changes it, and pending drills move to the new due date.

**Findings** (critical pillar, account subject):

- `drill_overdue` (severity 0.15): the pending drill is more than **14 days** past due. New critical
  accounts are due at once, so the grace period gives the user two weeks before it counts.
- `drill_failed` (severity 0.3): the latest completed drill failed. It clears when a later drill
  passes. `factsAt` is the completion time, so marking it fixed only sticks until the next failure.

A drill can't be completed for someone else's account, and `GET /drills` only returns the caller's.

## Consequences

- The critical pillar now has up to seven kinds per account. The four ADR 0013 items still add up to
  1.0. The new kinds mostly apply once those are done (a drill needs codes, a contact or a key, and
  `crit_single_key` needs a key), and pillar penalties are capped at the pillar total anyway.
- The key location is personal and encrypted. The label and model are not: they are needed to show
  findings and the emergency kit, and the user picks them.
- A drill is self-reported. Hirz can't check that recovery codes work. It reminds, records answers and
  turns "failed" into a task.

## Alternatives considered

- **Treating stored recovery codes as a "backup key".** Codes are a backup, and the finding counts them
  as one, but the inventory only lists keys and passkey providers. Codes stay on the account.
- **Computing due dates on read without a drills table.** That doesn't keep a history of past drills,
  which the UI shows and the emergency kit (a later Phase 2 item) will use.
- **Notifying when a drill is due.** It is left to the digest work later in Phase 2. Overdue drills
  already become findings and weekly-plan tasks.
