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
