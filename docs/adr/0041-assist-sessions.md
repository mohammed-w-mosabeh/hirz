# 0041 — Household assist sessions

- **Status:** accepted
- **Date:** 2026-12-04

## Context

PLAN §2.10 (P2): "admin 'assist session' checklists for less technical members". ADR 0019 lets a
household admin see a member's score, finding counts and task kinds, and their findings and weekly tasks
only when the member shares details or is a dependent. It never lets an admin change a member's data.
A parent sitting with a grandparent, or helping over the phone, needs more: to see what's left and tick
things off as they go, without taking over the account.

## Decision

**Consent each time (user's choice, 2026-12-04).** A household admin asks to help a member (re-auth
needed). The member sees the request on their own device, with who is asking and what they will be able
to do, and accepts or ignores it. A request lapses after 15 minutes. An accepted session lasts 2 hours.
Either side can end it at any time. Dependents accept too: helping is something done with someone.

**What the admin gets during a session.** A guided list built from the member's data:

- this week's tasks (as on the member's dashboard), which the admin can mark done or skipped;
- the checklist items that apply to the member's profile and aren't done, which the admin can tick or mark
  "not applicable". Items Hirz detected from the member's data stay as they are, as for the member.

That's all. No accounts, identities, vault, imports, settings, notification channels or legacy. Findings
appear as tasks show them, with reuse groups removed, as in ADR 0019 detailed views. The member's consent
is what allows the detail, for the duration of the session.

**Checks on every call.** The session is active and unexpired, the admin is still an admin of the same
household and the member is still in it. Otherwise `not_found`. Personal API tokens and CLI device tokens
never reach assist routes (ADR 0040 denylist, no `cli` flag).

**Audit.** `assist.requested`, `assist.accepted`, `assist.ended`, and each change as `assist.checklist`
or `assist.task`, with the admin as actor, the member as target and the session id in meta. Changes made
during a session go through the same services as the member's own (score, achievements, activity).

**Table** `assist_sessions` (id, household_id, admin_id, member_id, status requested/active/ended,
created_at, accepted_at, expires_at, ended_at), deleted with the household or either user. The export
lists the user's sessions on both sides (who, when), nothing else.

## Consequences

- During a session the admin sees the member's weekly tasks and open checklist items even if the member
  doesn't share details. The consent screen says so.
- An admin can't start a session without the member at their device (or on the phone with them), by
  design. Members who'd rather hand everything over can share details (ADR 0019) instead.

## Alternatives considered

- **Read-only guide for the admin, member ticks on their own device:** no new permission, but the person
  who needs help is the one who has to operate Hirz.
- **Printable assist sheet:** like the emergency kit page. Useful offline, records nothing.
- **Standing permission ("admins may always edit my checklist"):** one switch, but it outlives the moment
  and the member forgets it's on.
