# 0053 — Pre-launch security review: session switch fix, URL redaction in logs

- **Status:** accepted
- **Date:** 2026-12-05

## Context

Before the repository goes public, a fresh reviewer (an independent agent with no part in writing the
code) read the crypto, authorization, egress, extension, importer and deploy code. It reported one high
finding, one medium and five low. High and critical findings block the launch.

## Decision

**H1 (high), fixed: signing in as another user while carrying a session.** `startSession` rotated the
current session whenever one was present, and rotation keeps the old session's user. A login as B, sent
with A's cookie and CSRF token (anyone at A's unlocked browser who knows any account's password), returned
a session for **A** stamped with a fresh re-auth. That opened A's re-auth-gated routes: new credentials,
API tokens, export, deletion. Now `startSession` rotates only when the same user signs in again. Otherwise
it destroys the old session and creates one for the user who authenticated. `test/session-switch.test.ts`
fails on the old code and passes on the new.

**L2 (low), fixed: secrets in request-log URLs.** Fastify logged `req.url`. Invite tokens
(`/api/v1/invites/<token>`, `/join/<token>`), Pwned Passwords range prefixes and the OIDC callback query
(`code`, `state`) reached the logs at `info`. A request serializer (`LOG_SERIALIZERS`, also used by the test
harness) masks those path segments and drops every query string.

**Recorded, not fixed before launch:**

- **M1 (medium): guessing other members' passwords with household reuse tags.** Every member's client
  holds the HRK, so a member can compute tags for guesses and upload a fabricated import. A cross-member
  `pw_household_reused` finding then confirms a guess. This is an insider in the same household, already
  trusted with shared accounts. Mitigation needs a product decision (an opt-out per household, a per-member
  cap on distinct tags over time, or showing the finding only to the older entry). It is added to
  `docs/threat-model.md` as a known limitation.
- **L1:** an admin's client seals the HRK to any newly published member key. A stolen CLI device token can
  replace a member's key. Follow-up: drop `cli: true` from `PUT /household/me/box-key`, or confirm by
  fingerprint before sealing to a changed key.
- **L3:** login backoff is per IP and per IP+handle; a per-account soft lock is a follow-up.
- **L4:** an invitee who never adds a credential keeps a session, and the invite link can replace them
  until it expires. Follow-up.
- **L5:** CI actions pinned by tag. Fixed in the repository-hardening step (pinned by SHA).

## Consequences

- A browser can no longer be turned into a re-authenticated session of whoever was signed in before.
- Logs at the default level no longer give a reader a working invite link.
- The open items are listed here and in the threat model, so they stay visible after launch.
