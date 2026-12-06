# Hirz (حِرز)

**Your digital security, audited and tracked — on your own server.**

Hirz is a self-hosted, open-source personal & family security posture tracker: one `docker compose up`,
your data stays on your server, and over time it shows how secure your accounts, passwords, identities,
home network and domains are — and what to fix next.

**In 30 seconds:** import your password manager export (it is analysed in your browser; passwords never
leave it), add your email addresses, and Hirz gives you a 0–100 score and a short weekly plan: the five
fixes that raise it most, each with why it matters and how to do it. It keeps watching — new breaches,
infostealer logs, new devices on your home network, expiring domains — and tells you on the channel you
choose. One household can share it, in English or Arabic.

<p align="center">
  <img src="docs/images/dashboard.png" alt="Dashboard: Hirz score 39 out of 100 with category bars, and this week's plan of five fixes" width="49%">
  <img src="docs/images/dashboard-ar.png" alt="The same dashboard in Arabic, right to left" width="49%">
</p>

<details>
<summary>More screenshots (demo mode, fictional data)</summary>

| Findings                                                                             | Accounts                                                                        |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| ![Findings, biggest impact first, each with how to fix it](docs/images/findings.png) | ![Critical accounts with sign-in and recovery checks](docs/images/accounts.png) |
| **Passwords**                                                                        | **Identities & breaches**                                                       |
| ![Password health: weak, breached and reused counts](docs/images/passwords.png)      | ![Monitored email address and its breaches](docs/images/identities.png)         |

Regenerate with `pnpm --filter @hirz/web build && node scripts/screenshots.ts`.

</details>

> **Early release (v0.1.0, pre-release).** Hirz has not yet had an external security audit. Try it, report
> what you find, but don't rely on it as your only security tool yet.

> **Status: Phases 0–4 complete.** Passkey / password + TOTP / optional OIDC sign-in, English + Arabic
> (RTL) with room for community translations ([`docs/translating.md`](docs/translating.md)), a tamper-evident audit log, zero-knowledge vault import from 12 password managers (plus any CSV) and the `hirz` CLI
> (scheduled Bitwarden / KeePassXC / 1Password sync, `hirz scan domain`), breach, infostealer and username
> exposure monitoring, an account map with blast radius, compartmentalization, dormant accounts, security
> keys and recovery drills, the score with a weekly plan, checklist, programs, achievements and custom
> profiles, household mode with assist sessions, the home-network agent and device check-ins, domains with
> lookalike monitoring, self-hosted services, connected apps, data broker letters, notifications on nine
> channel types, printable reports and emergency kit, digital legacy, personal API tokens
> ([`docs/api.md`](docs/api.md)) and a read-only MCP server for AI assistants ([`docs/mcp.md`](docs/mcp.md)), provider plugins for extra breach services ([`docs/plugins.md`](docs/plugins.md)), Pro / MSP workspaces with branded reports ([`docs/msp.md`](docs/msp.md)), a browser extension ([`docs/extension.md`](docs/extension.md)), push notifications to the installed app on phones ([`docs/mobile.md`](docs/mobile.md)), encrypted backups, a self-audit page and a read-only demo mode. See [`PLAN.md`](PLAN.md), [`ROADMAP.md`](ROADMAP.md) and [`CHANGELOG.md`](CHANGELOG.md).

## Quick start

Use the signed image from GHCR, pinned by digest. Save the
[minimal compose file](docs/install/README.md#a-minimal-compose-file) as `compose.yml`, then:

```bash
docker compose up -d
docker compose logs hirz | grep "setup code"   # one-time code for the wizard
```

The current image references and verification commands are in
[Published images](docs/install/README.md#published-images). To build from source instead:

```bash
git clone https://github.com/mohammed-w-mosabeh/hirz && cd hirz && git checkout v0.1.0
docker compose up -d --build
```

Platform guides: [Raspberry Pi](docs/install/raspberry-pi.md), [Unraid](docs/install/unraid.md),
[Proxmox LXC](docs/install/proxmox-lxc.md), [TrueNAS SCALE](docs/install/truenas.md),
[Kubernetes / Helm](docs/kubernetes.md), and [behind Caddy, Traefik or Nginx Proxy Manager](docs/install/reverse-proxy.md).
Breach providers: [HIBP and XposedOrNot setup](docs/providers.md). Questions: [FAQ](docs/faq.md).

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

| Variable                                                         | Default                        | Notes                                                                                    |
| ---------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| `HIRZ_PUBLIC_URL`                                                | — (required)                   | Origin users open, e.g. `https://hirz.example.com`. WebAuthn RP ID is derived from it.   |
| `HIRZ_DATA_DIR`                                                  | `/data`                        | SQLite DB, generated master key, pre-migration backups.                                  |
| `HIRZ_PLUGIN_DIR`                                                | `$DATA_DIR/plugins`            | Provider plugin manifests (`docs/plugins.md`).                                           |
| `HIRZ_DB_URL`                                                    | `sqlite:$DATA_DIR/hirz.sqlite` | Or `postgres://…` (see `docker/compose.postgres.yml`).                                   |
| `HIRZ_MASTER_KEY` / `HIRZ_MASTER_KEY_FILE`                       | generated                      | 32 bytes, base64. Docker secrets work via `_FILE`.                                       |
| `HIRZ_PORT` / `HIRZ_HOST`                                        | `8080` / `0.0.0.0`             |                                                                                          |
| `HIRZ_TRUST_PROXY`                                               | `false`                        | `true`, a hop count, or CIDRs when behind a reverse proxy.                               |
| `HIRZ_LOG_LEVEL`                                                 | `info`                         | JSON logs with secret redaction.                                                         |
| `HIRZ_SESSION_IDLE_SECONDS` / `_ABSOLUTE_SECONDS`                | 7 d / 30 d                     |                                                                                          |
| `HIRZ_SETUP_TOKEN`                                               | random, logged                 | Pin the first-run setup code (automation).                                               |
| `HIRZ_DEMO_MODE`                                                 | `false`                        | Public read-only demo with fake data; **wipes all users on boot** (ADR 0018).            |
| `HIRZ_UPDATE_CHECK`                                              | `false`                        | Reserved. Shown on the self-audit page; the check itself isn't implemented yet.          |
| `HIRZ_SMTP_HOST` / `_PORT` / `_SECURE`                           | — / 587 / `starttls`           | SMTP relay for email notifications (`_SECURE`: `starttls`, `tls` or `none`).             |
| `HIRZ_SMTP_USER` / `_PASSWORD` / `_PASSWORD_FILE`                | —                              | Optional SMTP login. `_FILE` works with Docker secrets.                                  |
| `HIRZ_SMTP_FROM`                                                 | —                              | Sender address; required when `HIRZ_SMTP_HOST` is set.                                   |
| `HIRZ_BACKUP_PASSPHRASE_FILE` / `_PASSPHRASE`                    | — (backups off)                | Encrypted daily backups with an age passphrase (≥ 12 characters).                        |
| `HIRZ_BACKUP_RECIPIENT`                                          | —                              | Or encrypt to an age public key (`age1…`); add `HIRZ_BACKUP_IDENTITY_FILE` for tests.    |
| `HIRZ_BACKUP_DIR` / `HIRZ_BACKUP_KEEP`                           | `$DATA_DIR/backups` / 14       | Where backups go and how many to keep.                                                   |
| `HIRZ_OIDC_ISSUER`                                               | — (OIDC off)                   | Optional OIDC sign-in (Authelia, Authentik, Keycloak). See [docs/oidc.md](docs/oidc.md). |
| `HIRZ_OIDC_CLIENT_ID` / `_CLIENT_SECRET` / `_CLIENT_SECRET_FILE` | —                              | Client registered at the provider; required with `HIRZ_OIDC_ISSUER`.                     |
| `HIRZ_OIDC_TOKEN_AUTH` / `HIRZ_OIDC_NAME`                        | `client_secret_basic` / `SSO`  | Token endpoint auth (`client_secret_basic` or `client_secret_post`); button label.       |

The server refuses to start with invalid configuration or a master key that doesn't match the
database.

## Backups and restore

Set `HIRZ_BACKUP_PASSPHRASE_FILE` (or `HIRZ_BACKUP_RECIPIENT`) and Hirz writes an
[age](https://age-encryption.org)-encrypted SQLite snapshot every day, keeps the newest 14 and tests a
restore every month (Admin → Self-audit shows the results). Backups do **not** contain the master key:
keep the master key backup you confirmed at setup, you need both to restore.

```sh
# Make a backup now
docker compose exec hirz /nodejs/bin/node apps/server/src/main.ts backup
# Restore (stop the server first; the current database is kept as backups/pre-restore-*.sqlite)
docker compose stop hirz
docker compose run --rm hirz apps/server/src/main.ts restore /data/backups/hirz-20261129T030000Z.hirzbak.age
docker compose start hirz
```

Backups can also be decrypted with the standard `age` CLI (`age -d file.hirzbak.age`). Postgres
deployments should use `pg_dump`.

## How Hirz compares

|                                                       | Hirz                   | Aura                    | Mozilla Monitor         | Bitwarden reports | 1Password Watchtower | HIBP             |
| ----------------------------------------------------- | ---------------------- | ----------------------- | ----------------------- | ----------------- | -------------------- | ---------------- |
| Runs on your own server                               | ✅                     | —                       | —                       | ✅ (self-hosted)  | —                    | —                |
| Open source                                           | ✅ AGPL-3.0            | —                       | ✅                      | ✅                | —                    | —                |
| Free                                                  | ✅                     | —                       | ✅                      | Premium           | —                    | ✅ (individuals) |
| Email breach alerts                                   | ✅ (HIBP/XposedOrNot)¹ | ✅                      | ✅                      | On demand         | ✅                   | ✅               |
| Weak / reused / breached password audit               | ✅                     | In its password manager | —                       | ✅                | ✅                   | Pwned Passwords  |
| Works across password managers                        | ✅ 12 formats + CSV    | —                       | —                       | Own vault         | Own vault            | —                |
| Per-account 2FA, passkey and recovery coverage        | ✅                     | —                       | —                       | 2FA only          | 2FA, passkeys        | —                |
| Score and weekly fix plan                             | ✅                     | —                       | —                       | —                 | Score                | —                |
| Home network devices and exposed services             | ✅ (agent)             | —                       | —                       | —                 | —                    | —                |
| Your domains: email security, DNS, expiry, lookalikes | ✅                     | —                       | —                       | —                 | —                    | Domain breaches  |
| Household view                                        | ✅                     | ✅                      | —                       | Families plan     | Families plan        | —                |
| Data broker removal                                   | Letters (GDPR/CCPA)    | ✅                      | — (Monitor Plus closed) | —                 | —                    | —                |
| Credit monitoring, insurance                          | — (non-goal)           | ✅                      | —                       | —                 | —                    | —                |

Based on each product's public pages as of December 2026; corrections welcome in an issue. ¹ Breach data
comes from the provider you enable; Hirz has no breach database of its own.

## Why trust Hirz with my vault?

- Vault exports are parsed **in your browser**; only derived facts (strength, k-anonymous breach
  matches, HMAC reuse tags) reach the server. Plaintext passwords never leave your device.
- Sensitive columns are encrypted at rest with per-user keys (XChaCha20-Poly1305), wrapped by the
  instance master key. That protects a stolen database or backup, not a compromised running server.
- Strict CSP + Trusted Types, no third-party requests, no telemetry.
- Every sign-in and security change goes into a hash-chained, append-only audit log.

The full answer, including the known limits: [`docs/why-trust.md`](docs/why-trust.md). Also
[`docs/threat-model.md`](docs/threat-model.md), with decisions in [`docs/adr/`](docs/adr).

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

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[AGPL-3.0](LICENSE). Security issues: see [SECURITY.md](SECURITY.md).
