# 0039 — Digital legacy (emergency access)

- **Status:** accepted
- **Date:** 2026-12-03

## Context

PLAN §2.12 (P3): "trusted contact(s) receive the emergency kit (never secrets) after a configurable
inactivity period, with multiple warnings to the owner (dead man's switch)". §9 names `legacy_settings`
and `legacy_contacts`, §10 `GET/PUT /legacy`, contacts CRUD and `POST /legacy/contacts/:id/verify`, §11 a
daily `legacy-inactivity` job ("warnings then release"). The emergency kit itself is a client-side printable
page (ADR 0026); its data (accounts with recovery data, security keys and their locations, identities,
drills) is encrypted with the user's DEK under the master key, so the server can build it without the user
present. The zero-knowledge vault (ADR 0012) isn't part of the kit.

Hirz is self-hosted, often only on a LAN, and after its owner dies it may soon go offline or stay
unmaintained. A contact must not need to reach the Hirz server.

## Decision

**Delivery: the kit in the email (user's choice, 2026-12-03).** On release each verified contact gets one
plain-text email containing the kit as it is when that email is sent, in the contact's language, plus the owner's
optional note. It lists key locations, recovery contacts and numbered recovery steps per critical account,
in the third person ("their security key"), and says to try reaching the owner first. It holds no
passwords, codes or secrets: Hirz doesn't have them. The trade-off is accepted and stated in the UI: the
kit passes through mail providers and stays in the contact's inbox.

**Inactivity.** Activity = `users.last_active_at`, set at every sign-in (passkey, password, OIDC) and, at
most once an hour, by any request on a browser session. CLI device tokens, agent and check-in tokens
don't count, so a cron'd `hirz sync` can't keep a dead person's account "alive". An open browser tab can
only delay release until the session's absolute timeout (30 days by default). The period is 30 to 730 days
(default 90).

**Warnings.** Fixed stages 14, 7 and 1 day(s) before release, through a new notification event
`legacy_warning` (critical, delivered on every enabled channel regardless of routing; quiet hours apply
unless the channel lets critical alerts through). A stage is sent only after the previous one, at least
20 hours later, and release needs the last warning at least 20 hours old. So if Hirz was down during
the window, the owner still gets three warnings over about three days before anything is sent. Signing in
resets the cycle. There is no "I'm still here" link: mail scanners follow links, and a false sign of life
should never come from a robot.

**Contacts.** Up to 5, each with a name, email (encrypted with the user's DEK) and language. Verification
works without reaching Hirz: adding a contact emails them an explanation and an 8-character code, which
they read back to the owner, who enters it in Hirz. The code is stored hashed (SHA-256) and is valid for
7 days, with 5 attempts. Only verified contacts receive anything.

**Enabling** needs SMTP and the email provider on (Privacy page), at least one verified contact and at
least one enabled notification channel (otherwise warnings couldn't reach the owner). Every change (on/off,
period, note, contacts, verification, re-arm) needs a re-auth and is audited (`legacy.*`).

**Release.** The daily job (03:00 UTC) marks the release and queues one `legacy_release` job per verified
contact (deduplicated per contact and cycle, retried by the queue), then tells the owner (`legacy_released`
event). Once released, it stays released: activity afterwards doesn't send anything else, and the owner can
re-arm it from the Legacy page.

**Scope.** Per user, never household-wide; instance admins can't see other people's settings. Off in demo
mode. Deleting the account removes everything (cascade); the export includes settings, note and contacts
(names, emails, languages, verification dates), never code hashes.

## Consequences

- Each contact's kit is built when their email is sent (normally minutes after release; later only if
  sending is retried), from the owner's data at that moment. Nothing is sent again afterwards.
- A contact who changed their address after verification is still sent to the old one. The Legacy page
  shows when each contact was verified, so the owner can re-check.
- The owner's note is stored encrypted like other personal data (master key + DEK), not zero-knowledge:
  the server must be able to send it.

## Alternatives considered

- **A link to a kit page on Hirz:** keeps the kit out of mail but fails when the server is down, LAN-only or
  unmaintained, which is likely after a death. Rejected by the user.
- **Contact requests access, owner may refuse (Bitwarden-style):** needs the contact to reach Hirz. Could be
  added later as a second mode.
- **Verification by link:** needs the contact to reach Hirz, and mail scanners click links.
- **Release with no warnings delivered:** rejected; release always comes after the full warning sequence.
