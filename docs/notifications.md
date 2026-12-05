# Notifications

Hirz tells you when something changes: a breach that includes one of your addresses, a new device on
your network, a domain or certificate about to expire. Each user sets up their own channels under
**Settings → Notifications**, with a minimum severity, routing per event, quiet hours and an optional
weekly digest.

Channel settings (URLs, tokens, secrets) are encrypted with your own data key and are never shown again
after saving. Every outbound call goes through the egress module, and the matching provider must be
switched on by an admin under **Settings → Privacy**, where it is listed with what it sends.

| Channel         | What you enter                                                          |
| --------------- | ----------------------------------------------------------------------- |
| ntfy            | Server URL (yours or ntfy.sh), topic, optional token                    |
| Telegram        | Bot token and chat id                                                   |
| Gotify          | Server URL and application token                                        |
| Discord / Slack | Incoming webhook URL                                                    |
| Matrix          | Homeserver, room id and access token                                    |
| Webhook         | Any http(s) URL, optional signing secret                                |
| Email           | Your address (needs the operator's SMTP relay)                          |
| Web Push        | "Notify this device" on a phone or browser (see [mobile.md](mobile.md)) |

You can also paste an Apprise-style URL (`ntfy://`, `tgram://`, `gotify://`, …) and Hirz fills in the
fields.

**Detail level.** `minimal` sends only that something happened and a link back to Hirz. `full` adds
names (for example the breached service). Nothing secret is ever sent: no passwords, keys or recovery
codes.

## Webhook

Hirz sends `POST` with `Content-Type: application/json`:

```json
{
  "event": "identity_breach",
  "severity": "critical",
  "title": "New breach: ExampleCorp",
  "message": "One of your email addresses appears in the ExampleCorp breach.",
  "url": "https://hirz.example.com/breaches",
  "sentAt": "2026-12-05T10:00:00.000Z"
}
```

If you set a secret, each request carries
`X-Hirz-Signature: sha256=<hex HMAC-SHA256 of the raw body with your secret>`. Compare it in constant
time before trusting the request. A `429` with `Retry-After` is honoured. Private and loopback addresses
are refused, as for every outbound request.

## Email

Email goes through the SMTP relay the operator configured. Hirz has no mail service of its own.

| Variable                                      | Meaning                                           |
| --------------------------------------------- | ------------------------------------------------- |
| `HIRZ_SMTP_HOST`, `HIRZ_SMTP_PORT`            | Relay host and port (default 587)                 |
| `HIRZ_SMTP_SECURE`                            | `starttls` (default), `tls` or `none`             |
| `HIRZ_SMTP_USER`, `HIRZ_SMTP_PASSWORD(_FILE)` | Optional login; `_FILE` works with Docker secrets |
| `HIRZ_SMTP_FROM`                              | Sender address; required when a host is set       |

Messages are plain text: the title, the message and the link.
