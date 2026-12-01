# 0016 — Notification channels

- **Status:** accepted
- **Date:** 2026-11-29

## Context

PLAN §2.11 / Phase 1 step 7: email (SMTP), ntfy, generic webhook and Telegram. The Phase 1 "done
when" needs a "service breached" ntfy alert. Quiet hours, digests and per-channel routing are P2.
PLAN §9 sketches `notification_channels` (url_enc, min_severity, quiet_hours, enabled) and
`notifications_log`. PLAN §5.3–5.4: outbound traffic only through egress, providers off by default
and disclosed. PLAN §18.4: tokens are never logged or stored in plaintext.

## Decision

- **Channels belong to a user** (`owner_type = user`). The whole config is one JSON object encrypted
  under the user's DEK (`config_enc`, AAD `notification_channels|config_enc|<id>`):
  - ntfy: server URL (default `https://ntfy.sh`), topic, optional access token.
  - webhook: URL, optional signing secret.
  - Telegram: bot token, chat id.
  - email: recipient address.
- **Secrets are write-only** over the API: tokens and signing secrets are never returned, only a
  `hasSecret` flag. URL, topic, chat id and address are shown to their owner.
- **Admin gate:** each type needs its provider turned on by an admin on the Privacy page (`ntfy`,
  `webhook`, `telegram`, and a new **`email`** provider). Email also needs SMTP to be configured.
  Demo mode blocks everything.
- **Transport:**
  - ntfy, webhook and Telegram go through egress, which gives user-typed hosts (ntfy, webhook) the
    connect-time SSRF checks and no redirects.
  - ntfy uses **JSON publishing** to the server root (`{topic, title, message, priority, tags, click}`),
    so Arabic titles survive. Header-based publishing would need RFC 2047 encoding.
  - Webhook: `POST` JSON `{event, severity, title, message, url, sentAt}`. With a secret, it adds
    `X-Hirz-Signature: sha256=<HMAC-SHA256(secret, body)>`.
  - Telegram: `sendMessage` in plain text, no link previews.
  - Email: **Nodemailer** (PLAN §4) with operator SMTP settings `HIRZ_SMTP_HOST`, `_PORT`, `_SECURE`
    (`starttls` | `tls` | `none`), `_USER`, `_PASSWORD` / `_PASSWORD_FILE` and `_FROM`. Plain text
    only. SMTP is operator configuration, so it isn't routed through HTTP egress, and LAN relays are
    allowed.
- **Privacy by default:** each channel has a detail level, and the default is **`minimal`**.
  - `minimal`: generic text and a link to Hirz ("A service you use was breached. Open Hirz for
    details."). Public ntfy topics can be read by anyone who knows the topic name.
  - `full`: adds public breach names and the account's site, never email addresses or anything
    secret.
  - Messages are written in the user's locale (en or ar) from `notify.*` catalog strings.
- **Events (P1):**
  - `service_breached`, severity critical: one per new service-breached finding.
  - `identity_breach`, severity warning: new breaches for a monitored email, one per check.
  - `test`, severity info.
  - Each channel has `min_severity` (default `warning`).
- **Delivery:** `notify(user, event)` queues one `notify` job per matching channel. The payload
  carries ids only. The dedupe key is `channel + event key`, so a retried catalog sync doesn't alert
  twice. Network errors, 429 and 5xx retry with backoff. 4xx (bad token, unknown topic) is
  permanent. Every attempt writes `notifications_log` (`channel`, `event`, `severity`, `status`,
  error code), never the message text. A channel stores `last_sent_at` and `last_error`.
- **Testing a channel:** `POST /notifications/channels/:id/test` sends at once, without the queue, and
  returns the result.

## Consequences

- Self-hosted ntfy or webhook targets on LAN addresses are still refused by egress (ADR 0009).
- New dependency: `nodemailer` (MIT-0) and `@types/nodemailer` (dev).

## Alternatives considered

- ntfy header publishing: needs RFC 2047 for non-ASCII titles. JSON publishing is simpler.
- Apprise URLs for every channel: P2 (PLAN §2.11).
- Sending email over HTTP APIs (Mailgun and similar): ties users to a vendor. SMTP works with any of
  them.

## Amendment (Phase 2, 2026-12-01): routing, quiet hours, weekly digest

**Routing.** Each channel has `routes`, a set of groups:

- `breaches`: service breached, identity breach, infostealer hit, domain breach;
- `network`: new device, agent offline;
- `domains`: domain or certificate expiry, lookalike;
- `digest`.

A channel created before this change has `null`, which means every alert group but no digest. A test
message always goes out. The severity threshold (`min_severity`) still applies to alerts.

**Quiet hours.** `quiet_hours = { start, end, allowCritical }` (HH:MM, in the user's `timezone`; the
window may cross midnight; start ≠ end).

- When a message is queued inside the window, its notify job gets `run_at` = the end of the window,
  so it is delayed, never dropped.
- Critical events skip the wait when `allowCritical` is set.
- The check happens at enqueue time. Changing the quiet hours doesn't move messages already queued.

**Weekly digest** (event `digest`, info):

- **Opt-in per channel** via the `digest` route. It ignores the channel's severity threshold, because
  choosing the route is the opt-in.
- **Schedule:** the planner looks every minute for users with a digest channel whose local time is
  Monday 09:00 or later. One job per user and week, keyed on that Monday's local date.
- **Content:** numbers only, at every detail level: score, change since the snapshot 7 days earlier,
  open findings, and findings first seen in the last 7 days. Job payloads and refs carry those
  numbers, never names.
- Quiet hours apply to the digest like any other message.

## Amendment (Phase 2, 2026-12-01): Gotify, Discord, Slack, Matrix, Apprise URLs

Four more channel types, each with its own provider (off by default):

| Type      | Provider hosts                    | Request                                                                                         |
| --------- | --------------------------------- | ----------------------------------------------------------------------------------------------- |
| `gotify`  | the user's server (user host)     | `POST <server>/message`, `X-Gotify-Key`, priority 2/5/8                                         |
| `discord` | `discord.com`, `discordapp.com`   | `POST` webhook URL, `content` with `allowed_mentions: { parse: [] }` (never pings)              |
| `slack`   | `hooks.slack.com`                 | `POST` incoming-webhook URL, `text`                                                             |
| `matrix`  | the user's homeserver (user host) | `PUT /_matrix/client/v3/rooms/<room>/send/m.room.message/hirz-<time>`, bearer token, `m.notice` |

- Egress now allows `PUT`, which only Matrix uses.
- Discord and Slack webhook URLs are secrets, so they are encrypted like other channel secrets, and the
  channel's target shows only the service name.

**Apprise URLs.** `parseAppriseUrl` (shared, used by the add-channel form) turns the Apprise forms of
the supported services into channel settings: `ntfy(s)://`, `gotify(s)://`, `discord://`,
`slack://`, `matrix(s)://token@host/!room`, `tgram://`, `json(s)://` and `mailto://` (address only;
mail goes out through the server's SMTP). The result is still validated by `channelConfigSchema`.
Hirz doesn't bundle Apprise itself (a Python dependency), and other schemes are rejected.
