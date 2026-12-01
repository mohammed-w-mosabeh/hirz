# 0030 — Devices: manual entries with guided checks

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.8 (P3): "Device check-in via agent (Linux/Windows/macOS): OS version & pending updates, disk
encryption, firewall, screen lock, auto-updates" and "Manual device entries for phones/tablets with
guided checks." §9 sketches `endpoints (id, user_id, agent_id NULL, name, os, posture json, last_seen)`.
The Devices pillar (5 %, ×1.6 for high-risk) so far only had checklist items behind it.

This ADR covers the manual part; agent check-ins reuse the same table and checks (amendment to follow).

## Decision

**Table `endpoints`**, owned by one user (cascade on user delete; purged with the user's data, in the
export). Columns as in §9 plus `kind` (phone / tablet / laptop / desktop), `source` (manual / agent),
`os_version`, `reviewed_at`, `updated_at`. The name is the user's own label, stored plainly like account
labels; no serial numbers, MACs or IMEIs are asked for. At most 50 devices per user.

**Checks** (`DEVICE_CHECKS`), each answered yes / no / not sure, and only those that apply to the kind:

| Check                                | Phone | Tablet | Laptop | Desktop | Finding on "no"       | Severity |
| ------------------------------------ | :---: | :----: | :----: | :-----: | --------------------- | -------- |
| still gets security updates          |   ✓   |   ✓    |   ✓    |    ✓    | `dev_os_unsupported`  | 1.0      |
| automatic updates                    |   ✓   |   ✓    |   ✓    |    ✓    | `dev_no_auto_updates` | 0.6      |
| screen lock                          |   ✓   |   ✓    |   ✓    |    ✓    | `dev_no_screen_lock`  | 0.9      |
| disk encryption                      |       |        |   ✓    |    ✓    | `dev_unencrypted`     | 0.8      |
| official apps, not jailbroken/rooted |   ✓   |   ✓    |        |         | `dev_unofficial_apps` | 0.6      |
| locate / wipe remotely               |   ✓   |   ✓    |   ✓    |         | `dev_no_find_my`      | 0.3      |
| automatic backup                     |   ✓   |   ✓    |   ✓    |    ✓    | `dev_no_backup`       | 0.4      |
| firewall                             |       |        |   ✓    |    ✓    | `dev_no_firewall`     | 0.3      |
| SIM PIN                              |   ✓   |        |        |         | `dev_no_sim_pin`      | 0.2      |
| standard (non-admin) daily account   |       |        |   ✓    |    ✓    | `dev_admin_user`      | 0.2      |

Mobile disk encryption isn't asked: current iOS and Android encrypt once a screen lock is set. "Not
sure" raises nothing (it stays visible as unanswered). Answers for checks that don't apply are dropped
on write. All device findings are tier `high`, subject type `device`, labelled with the device name.

**Guided.** Each question has a "how to check" text per system (iOS, Android, Windows, macOS, Linux,
ChromeOS where it differs), falling back to a generic one; en + ar.

**Review cadence.** Saving the guided checks sets `reviewed_at`. A device never reviewed, or reviewed more
than 180 days ago, raises `dev_review_due` (0.1): settings drift.

**Checklist.** New auto-checks tick the matching checklist items when every device of the relevant
kind answered yes (and at least one exists): `phone_lock`, `phone_updates` (auto-updates + supported),
`sim_pin`, `os_updates`, `disk_encryption`, `backups`, `firewall`, `standard_user` (computers).

**API.** `GET/POST /api/v1/devices`, `PATCH/DELETE /api/v1/devices/:id` (user policy, owner only;
strict schemas — the client can't set `source` or `agent_id`). Add and remove are audited.

## Consequences

- Scores move for users who add devices (Devices pillar gains findings); golden tests don't cover
  devices, so existing scores are unchanged.
- The authz-matrix test now uses one source address per role: with these routes it sends more than the
  global 300 requests/minute per address.
- Household admins don't see members' devices yet (only scores and findings summaries, as before).

## Alternatives considered

- **One finding kind per device with a list of failed checks:** fewer rows, but the planner and "why
  this score" work per finding; separate kinds give each fix its own effort and wording.
- **Asking for the OS version and judging support automatically:** needs an end-of-life dataset per
  model and OS (e.g. endoflife.date); possible later, the user's answer is enough for now.
