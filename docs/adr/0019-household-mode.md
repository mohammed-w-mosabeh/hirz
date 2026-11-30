# 0019 — Household (family) mode

- **Status:** accepted
- **Date:** 2026-11-30

## Context

PLAN §2.10 / §5.1 / §5.3 / §16 Phase 2: a household with roles admin / member / dependent; email or
link invites; the admin sees members' scores, findings summaries and tasks but never their secrets or
plaintext identifiers unless the member shares them; dependents' data is visible to admins by design
and disclosed; shared household accounts; cross-member password reuse through a Household Reuse Key
(HRK) that the server can't unwrap. Phase 2 done-when: "household admin sees members' scores without
their secrets; cross-member reuse detected".

Until now Hirz had exactly one user (the instance admin created by the setup wizard) and no way to
register anyone else. PLAN doesn't define a household score, how a member's X25519 key pair is
derived, or what happens to the HRK when someone leaves.

## Decision

**Instance vs household roles.** `users.role` (`admin | user`) stays the _instance_ role: who runs the
server (providers, backups, jobs, audit). Household roles live on `household_members.role`
(`admin | member | dependent`). Only an instance admin can create a household (households create
users, so the server owner stays in control). A user belongs to at most one household (v1). A
household always keeps at least one household admin: the last admin can't leave, be removed, or be
demoted.

**Invites.** A household admin creates an invite with a role, an optional display-name hint, and an
optional email address. The token is 32 random bytes (base64url) shown once as a link
(`<public url>/join/<token>`); only `SHA-256(token)` is stored. Invites expire after 7 days and are
single-use; the `cleanup` job deletes expired ones. If email notifications are configured (ADR 0016
SMTP), the link can also be emailed. The address is encrypted with the inviting admin's DEK and
dropped once the invite is accepted. Creating, revoking and member changes require re-auth (PLAN
§5.3). Accepting:

- `GET /api/v1/invites/:token` (public, rate-limited) returns household name, role and inviter display
  name, or `not_found` for unknown, expired or used tokens. It gives no other information.
- `POST /api/v1/invites/:token/accept` (public, rate-limited): without a session it creates a new
  instance `user` and the membership, then starts a session. The web app continues with the same
  credential step as the setup wizard (passkey, or password + TOTP). A user created this way who never
  added a credential can be replaced by accepting the same invite again (the same rule as ADR 0007's
  half-created admin), so an abandoned tab can't burn the invite. With a session from a user who isn't
  in a household, it adds that existing user instead.
- Dependents see a disclosure at acceptance ("household admins can see your findings in detail")
  and must acknowledge it (`acknowledgeDependent: true`).

**What household admins see** (`GET /api/v1/household/members/:id/summary`):

| Member's role / setting        | Score & pillars | Finding counts by kind & severity | Weekly tasks | Finding details (domains, breach names) |
| ------------------------------ | --------------- | --------------------------------- | ------------ | --------------------------------------- |
| member (default)               | yes             | yes                               | kind only    | no                                      |
| member with "share details" on | yes             | yes                               | full         | yes                                     |
| dependent                      | yes             | yes                               | full         | yes                                     |

Never visible to anyone but the owner: passwords (Hirz never has them), identifiers (emails,
phones, usernames), notes, notification channels. "Share details with household admins" is a
per-member setting, off by default and logged in the audit trail when changed. Every summary view by an
admin is audited (`household.summary_viewed`).

**Household score** = the mean of members' current total scores (members with no score yet are left
out and counted in `coverage`), plus a per-member list. Snapshots use `score_snapshots`
(`owner_type = household`) in the nightly `score-snapshot` job. Shared-account findings (below) count
toward each member's score through the account owner.

**HRK distribution (PLAN §5.1).**

- Each member has an X25519 key pair derived from their Client Secret (ADR 0012):
  `seed = HKDF(CS, "hirz-household-box-v1")` → `crypto_box_seed_keypair` (libsodium, worker chunk only).
  The public key is uploaded to `household_members.box_public_key`. The CS, seed and secret key never
  leave the client.
- The household admin's client generates the HRK (32 random bytes) the first time an admin is unlocked
  after creating the household, and seals it to its own public key. Whenever an unlocked admin client
  sees a member with a public key but no `hrk_wrapped`, it seals the HRK to that key (`crypto_box_seal`)
  and stores it (`PUT /api/v1/household/members/:id/hrk`). The server only checks shape and membership;
  it can't open sealed boxes. It enforces three ordering rules: the first HRK must be sealed by an admin
  to themselves; after that only an admin who already holds it can hand it on; and each wrap names the
  public key it was sealed to (`forKey`), which must still be the member's current key.
- Publishing a new public key (the member's CS was reset) drops their wrap. If nobody holds the HRK any
  more, every household tag is dropped too, because no new tag could ever match them.
- Members open their HRK on unlock and compute `household_reuse_tag = HMAC(K, password)` truncated to
  96 bits, where `K = HKDF(HRK, "hirz-household-reuse-v1")` (domain separation from the raw HRK), during
  import, next to the personal `reuse_group`. Entries imported before the member had the
  HRK have no household tag. The Family page says so and offers re-import.
- **Key-substitution mitigation.** A malicious server could swap a member's public key for its own
  and receive the HRK. Each side can compare a short fingerprint (the first 10 bytes of
  `SHA-256(public key)` as five groups of four hex digits) on the Family page. Verification is optional
  and documented in the threat model.
- **Removal.** Removing a member deletes their `household_reuse_tag`s and wraps. They still know the
  old HRK, which only matters together with a database copy, so the household is marked "HRK rotation
  recommended". Rotating creates a new HRK, clears every household tag, and asks members to re-import.

**Cross-member reuse.** The server groups the latest merged vault entries of all household members by
`household_reuse_tag`. A tag held by two or more _different_ members creates a `pw_household_reused`
finding for each involved member, on their own account. The member sees their own domain and "the same
password is used by N other household member(s)". Other members' names, domains and usernames are never
shown. Admins see the count in summaries. Reuse within a single member's vault stays the existing
`pw_reused` finding. Imports keep household tags only from members who currently hold the HRK.

**Shared household accounts.** Accounts with `household_id` set (router, ISP, streaming, utilities) are
visible to every member and have one owning member (`user_id`). The owner gets their findings like any
other account. Household admins create and reassign them, and owners can share or unshare their own
accounts. Other members see a read-only view: site, name, importance, 2FA methods and owner, never
notes, identities or recovery details. Reassigning re-encrypts the notes under the new owner's DEK and
drops the old owner's identity and recovery links. Only manually entered accounts can be reassigned:
imported ones would come back for their old owner on the next vault sync. Leaving makes the leaver's
shared accounts personal again.

**Data lifecycle.** Leaving or being removed deletes the membership row, household tags and HRK wrap.
The user account and personal data stay; the user can delete their account from Settings. Deleting a
household requires that it has only one member left (the admin). "Delete all my data" (ADR 0017) also
leaves the household. The JSON export includes the user's own membership and role, never other
members' data.

**Delivery in three commits:** (a) households, invites, onboarding, roles, summaries, household score,
Family page; (b) HRK + cross-member reuse; (c) shared accounts.

## Consequences

- Hirz becomes multi-user. The authz matrix gains household roles (household admin, member, dependent,
  outsider), and every household route checks membership in its handler.
- New users can only enter through invites from a household admin, and households only through the
  instance admin. There is no open registration.
- The HRK only exists in members' clients, so cross-member reuse needs each member to import while
  holding the HRK. That is a deliberate cost of zero knowledge.
- A malicious household admin can't read members' identifiers through Hirz. They can see dependents'
  details, which is disclosed. Abuse cases go into `docs/threat-model.md`.

## Alternatives considered

- **Household role on `users.role`**: mixes "runs the server" with "manages the family", and breaks
  the Phase 1 authz matrix.
- **Server-generated HRK, or a server-side key-agreement escrow**: the server could compute household
  tags for guessed passwords. This violates PLAN §5.1.
- **WebCrypto X25519 + HKDF + AES-GCM instead of libsodium sealed boxes**: works in current browsers.
  But libsodium is already the CLI-compatible primitive (Phase 2 CLI) and `crypto_box_seal` is a vetted
  construction. Kept in the worker chunk, as with Argon2id (ADR 0012).
- **Showing which member shares a password**: more actionable, but it would reveal another member's
  account. Members can talk to each other; Hirz doesn't disclose it.
- **Open self-registration**: not wanted for a self-hosted family server.
