# 0046 — Pro / MSP mode: client workspaces and branded reports

- **Status:** accepted
- **Date:** 2026-12-04

## Context

PLAN §2.13 (P4): "multiple client workspaces (small offices, families) with branded PDF reports". The
person running the instance (a managed-service provider, a consultant, the family's IT person) looks
after several groups of people. Hirz is zero-knowledge (ADR 0012, 0019): nobody but the owner reads
identifiers or secrets, and household admins see scores and counts, not details. An MSP must not get
more than a household admin does, and a client must decide what its provider sees.

Households already are the grouping we need: members, roles, invites, an aggregate score with nightly
snapshots. What is missing is a way for the operator to run many of them without belonging to them, a
consented overview, and branding on printed reports.

## Decision

**A workspace is a household.** No new tenant layer: every row already hangs off a user, and users off at
most one household. Per-table tenant ids across ~60 tables would add risk for no isolation gain, since
the operator is the instance admin either way. Operators who need hard isolation between clients run
one instance per client (one Helm release each, ADR 0043).

**MSP mode** is an instance setting, off by default (`Settings → Admin → MSP`). Turning it on shows the
workspace console to instance admins and the sharing switch to household admins. It doesn't change what
anyone can see by itself.

**Creating a workspace.** An instance admin creates a household _without joining it_, together with a
single-use admin invite (the same 7-day invite, ADR 0019) for the client's first administrator. The
operator may issue a new admin invite only while the workspace has no admin member yet. After that only
the client's admins invite people, so the operator can't plant accounts in a running workspace. A
workspace with no members can be deleted by the operator; one with members can't (members leave, or the
client's admin deletes it, as today).

**Consent.** A household admin turns on "Share an overview with {provider}" on the Family page. Off by
default, audited both ways, visible to every member of the household (disclosure). While it is off the
console shows only the name, member counts and whether an admin has joined.

**What the overview contains** (only when shared): household score and coverage, its 90-day trend
(nightly snapshots), open-finding counts by severity band (critical ≥ 9, high ≥ 7, medium ≥ 4, low) and
the five most common finding kinds with counts, summed over members. No member names, no per-member
scores, no finding details, no domains or identifiers, regardless of members' "share details" setting.
Every overview read is audited (`msp.overview_viewed`).

**Branding.** Name (required in MSP mode), a contact line and an accent colour, plus an optional logo:
PNG or JPEG only (checked by magic bytes, never SVG, which can carry script), at most 64 KiB, stored as a
data URL in instance metadata and shown through `img-src data:` (already allowed by the CSP). Every
signed-in user can read the branding, because it appears on their reports.

**Branded reports.** Printing stays in the browser (ADR 0026). With MSP mode on, the personal and
household posture reports carry the provider's logo, name, contact line and accent colour ("Prepared with
{provider}"). The console prints a client report per shared workspace from the overview above. Arabic
and RTL work as for the other sheets.

## Consequences

- No migration of existing data; one nullable "shared at / by" pair on households.
- The operator's power is unchanged (instance admin already runs providers, backups and the audit log);
  what they learn about clients is the overview, and only with consent.
- One instance holds every client: a compromise of the server affects them all. The threat model says
  so and points to one instance per client for operators who need separation.
- Not covered: billing, per-workspace provider settings, white-labelling the web app itself.
