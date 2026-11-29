# Hirz (حِرز)

**Your digital security, audited and tracked — on your own server.**

Hirz is a self-hosted, open-source personal & family security posture tracker: one `docker compose up`,
your data stays on your server, and over time it shows how secure your accounts, passwords, identities,
home network and domains are — and what to fix next.

> **Status: Phase 0 (foundation).** Encryption, sign-in (passkeys / password + TOTP), the setup wizard,
> English + Arabic (RTL) UI and the tamper-evident audit log work today. Password health, breach
> monitoring, scoring and the weekly plan arrive in Phase 1. See [`PLAN.md`](PLAN.md).

## Quick start

```bash
git clone <this repo> hirz && cd hirz
docker compose up -d --build
docker compose logs hirz | grep "setup code"   # one-time code for the wizard
```

Open <http://localhost:8080>, choose your language, enter the setup code, create the admin with a
**passkey**, and store the **master key** the wizard shows you.

- **Passkeys need a secure context.** `http://localhost` works; anything else needs HTTPS. For a
  domain with automatic TLS use `docker/compose.caddy.yml`:
  `HIRZ_DOMAIN=hirz.example.com docker compose -f docker/compose.caddy.yml up -d`.
- Over plain-HTTP LAN, choose **password + authenticator app** instead.
- **Back up the master key.** It is generated into the data volume (`/data/master.key`) unless you
  provide `HIRZ_MASTER_KEY` / `HIRZ_MASTER_KEY_FILE`. Losing it means losing encrypted data. Keep a
  copy _outside_ the server.

## Configuration

| Variable                                          | Default                        | Notes                                                                                  |
| ------------------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------- |
| `HIRZ_PUBLIC_URL`                                 | — (required)                   | Origin users open, e.g. `https://hirz.example.com`. WebAuthn RP ID is derived from it. |
| `HIRZ_DATA_DIR`                                   | `/data`                        | SQLite DB, generated master key, pre-migration backups.                                |
| `HIRZ_DB_URL`                                     | `sqlite:$DATA_DIR/hirz.sqlite` | Or `postgres://…` (see `docker/compose.postgres.yml`).                                 |
| `HIRZ_MASTER_KEY` / `HIRZ_MASTER_KEY_FILE`        | generated                      | 32 bytes, base64. Docker secrets work via `_FILE`.                                     |
| `HIRZ_PORT` / `HIRZ_HOST`                         | `8080` / `0.0.0.0`             |                                                                                        |
| `HIRZ_TRUST_PROXY`                                | `false`                        | `true`, a hop count, or CIDRs when behind a reverse proxy.                             |
| `HIRZ_LOG_LEVEL`                                  | `info`                         | JSON logs with secret redaction.                                                       |
| `HIRZ_SESSION_IDLE_SECONDS` / `_ABSOLUTE_SECONDS` | 7 d / 30 d                     |                                                                                        |
| `HIRZ_SETUP_TOKEN`                                | random, logged                 | Pin the first-run setup code (automation).                                             |
| `HIRZ_DEMO_MODE`, `HIRZ_UPDATE_CHECK`             | `false`                        | Reserved (Phase 1).                                                                    |
| `HIRZ_SMTP_HOST` / `_PORT` / `_SECURE`            | — / 587 / `starttls`           | SMTP relay for email notifications (`_SECURE`: `starttls`, `tls` or `none`).           |
| `HIRZ_SMTP_USER` / `_PASSWORD` / `_PASSWORD_FILE` | —                              | Optional SMTP login. `_FILE` works with Docker secrets.                                |
| `HIRZ_SMTP_FROM`                                  | —                              | Sender address; required when `HIRZ_SMTP_HOST` is set.                                 |

The server refuses to start with invalid configuration or a master key that doesn't match the
database.

## Why trust Hirz with my vault?

- Vault exports will be parsed **in your browser**; only derived facts (strength, k-anonymous breach
  matches, HMAC reuse tags) reach the server. Plaintext passwords never leave your device.
- Sensitive columns are encrypted with per-user keys (XChaCha20-Poly1305), wrapped by a master key
  only you hold.
- Strict CSP + Trusted Types, no third-party requests, no telemetry.
- Every sign-in and security change goes into a hash-chained, append-only audit log.

Details: [`docs/threat-model.md`](docs/threat-model.md), decisions in [`docs/adr/`](docs/adr).

## Development

```bash
corepack enable && pnpm install
pnpm --filter @hirz/web build
HIRZ_PUBLIC_URL=http://localhost:8080 HIRZ_DATA_DIR=./data-dev pnpm --filter @hirz/server start
pnpm --filter @hirz/web dev           # Vite on :5173, proxies /api to :8080

pnpm lint && pnpm typecheck && pnpm test
docker compose -f docker/compose.test.yml up -d   # optional Postgres for tests
HIRZ_TEST_PG_URL=postgres://hirz:hirz@127.0.0.1:55432/hirz_test pnpm test
pnpm e2e                               # Playwright (needs a web build)
```

The server runs TypeScript directly via Node's type stripping (Node ≥ 22.18; ADR 0006).

## License

[AGPL-3.0](LICENSE). Security issues: see [SECURITY.md](SECURITY.md).
