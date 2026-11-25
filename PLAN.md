# Hirz — Build Plan (v2, reviewed)

> **Hirz** (حِرز — "a fortified safekeeping place") is a self-hosted, open-source **personal & family security posture tracker**. It is to your digital life what openGym is to your body: one `docker compose up`, your data stays on your server, and it shows you — over time — how secure your accounts, passwords, identities, home network and domains are, and what to fix next.

This document is the single source of truth for building Hirz. Claude Code: read it fully before writing code, then build phase by phase (Section 16). Do not weaken the security model (Section 5) — it is the product. If anything here is ambiguous or contradictory, stop and write an ADR (Section 18) before deciding.

---

## 1. Product summary

**One-liner:** "Your digital security, audited and tracked — on your own server."

**Problem:** People's security posture is scattered: breach alerts in one place (HIBP / Mozilla Monitor), password health locked inside one password manager, 2FA status nowhere, home network and domains never checked. Paid suites (Aura, LifeLock, NordProtect, ~$10–25/mo) are US-centric (credit/SSN/insurance) and require uploading your identity to a third party. Free built-ins (Chrome Password Checkup, Bitwarden reports, 1Password Watchtower, Enpass audit) only see their own vault and give a snapshot, not progress.

**Hirz's position:**
1. **Vendor-neutral** — imports from every password manager/browser at once.
2. **Beyond passwords** — identities, accounts, 2FA/passkeys, recovery, home network, domains, devices, connected apps.
3. **Progress over time** — score, history, heatmap, weekly tasks, streaks (the openGym loop).
4. **Family mode** — one technical person secures the whole household from one server.
5. **Zero-knowledge imports** — plaintext passwords never reach the server (Section 5).

**Product principles:** no telemetry, no ads, no phone-home (update check is opt-in); every external call is disclosed and can be disabled; calm, explainable, actionable.

**Target users:** self-hosters (r/selfhosted), privacy-conscious individuals, the "family IT person", freelancers/small offices, security students.

**License:** AGPL-3.0.

---

## 2. Feature catalogue

Legend: **[C]** = exists at a competitor (parity), **[+]** = improved over competitors, **[N]** = new / not offered by competitors. **[P0–P4]** = build phase (Section 16). The phase tag on each item is authoritative.

### 2.1 Password health (from vault imports)
- [C][P1] Importers: Bitwarden (JSON/CSV), 1Password (1PUX/CSV), Chrome/Edge/Brave CSV, Firefox CSV, KeePassXC CSV, Apple Passwords CSV, Proton Pass (JSON/CSV).
- [C][P2] More importers: LastPass CSV, Dashlane CSV, KeePass 2 XML, Enpass JSON, NordPass CSV, generic CSV with column mapping UI.
- [+][P1] Multiple imports merged and deduplicated across managers (same domain + username blind index).
- [C][P1] Breached passwords via HIBP Pwned Passwords range API (k-anonymity, free, no key, `Add-Padding: true`).
- [C][P1] Weak passwords (zxcvbn-ts score 0–4 + crack-time bucket, with common/Arabic-transliteration dictionaries where available).
- [C][P1] Reused passwords (grouped; show which accounts share one).
- [C][P1] Unsecured URLs (http:// logins).
- [C][P1] Inactive 2FA: site supports 2FA but entry has no TOTP (2fa.directory dataset).
- [C][P1] Passkey available but not used (passkeys dataset — verify source/license at build time).
- [+][P1] **"Changed since breach"**: the site had a breach after the password's last-modified date → rotate.
- [+][P1] Password age (stale > N months, configurable).
- [N][P2] Cross-member reuse in family mode (household HMAC key, Section 5.1).
- [N][P2] **Re-import diffing**: what you fixed and what regressed since the last import.
- [+][P2] **Scheduled vault sync via CLI** (see 2.13).

### 2.2 Identity & breach monitoring
- [C][P1] Monitor emails for breaches: provider abstraction with HIBP `breachedaccount` (user-supplied API key) and **XposedOrNot** (free) as fallback. Disclose to the user that the full identifier is sent to the chosen provider.
- [C][P1] Breach details: date, data classes exposed, verified/sensitive/fabricated flags.
- [+][P1] **Per-breach remediation playbook** generated from data classes (YAML in `data/playbooks/`).
- [N][P1] **"A service you use was breached"**: when the breach catalog adds a breach whose domain matches an account in the user's inventory, alert immediately — even before the user's email shows up — and create a "rotate password + check sessions + check 2FA" task.
- [+][P1] Acknowledge / resolve breaches with history.
- [C][P2] Phone number exposure (where a provider supports it).
- [C][P2] Domain-wide breach monitoring for owned domains (HIBP domain search; requires domain verification on HIBP — document the steps).
- [N][P2] **Infostealer exposure check** (e.g. Hudson Rock free OSINT endpoint — verify terms, rate limits, and data handling; keep behind a provider adapter, opt-in). A hit = active session-theft risk → playbook: clean/reinstall the device, sign out all sessions, rotate passwords, revoke tokens.
- [N][P3] Username exposure for **your own** handles across popular sites (Sherlock/Maigret-style site list), framed as "accounts you may have forgotten to close". Only for identities owned by the requesting Hirz user; rate-limited.

### 2.3 Account inventory ("account map")
- [N][P1] Unified inventory built from vault imports + manual entry.
- [N][P1] Per account: domain, label, identity used (email/phone/username), 2FA methods (none / SMS / email / TOTP / push / hardware key / passkey — multiple allowed), recovery methods (recovery email, recovery phone, recovery codes stored: yes/no + location label), importance tier (critical/high/normal — auto-suggested from `data/critical-domains.yml`: primary email, password manager, banking, cloud storage, domain registrar, mobile carrier, Apple/Google/Microsoft ID), last reviewed, notes.
- [N][P1] **Critical-account hardening checklist**: phishing-resistant 2FA (passkey/hardware key), recovery codes stored offline, recovery email/phone verified and owned, no SMS fallback where avoidable.
- [N][P1] **SMS / phone single-point-of-failure report**: every account whose 2FA or recovery relies on one phone number; SIM-swap explanation; carrier port-out PIN/lock checklist item.
- [N][P2] **Security key & passkey inventory**: physical keys (YubiKey, Titan…) and passkey providers (iCloud Keychain, Google Password Manager, Bitwarden, 1Password…); which accounts each is enrolled on; finding when a critical account has a single key and no backup.
- [N][P2] **Recovery fire drill**: every 3–6 months (configurable) per critical account, a guided drill: recovery codes location still valid? recovery email/phone still yours? backup key works? Stale or failed drill = finding.
- [N][P3] **Blast-radius graph**: which accounts can reset which (email X recovers 34 accounts → protect it first). Recovery edges come from account → identity links and declared recovery methods.
- [N][P3] Import account domains from Google Takeout / browser history export (parsed client-side).
- [N][P3] Dormant accounts → "delete this account" task with deletion link (JustDeleteMe-style dataset, verify license).
- [N][P3] **Email compartmentalization score**: accounts per email; recommend aliases (SimpleLogin, addy.io, Firefox Relay, Apple Hide My Email) for low-tier accounts and a separate, unpublished email for critical ones.

### 2.4 Score, progress & gamification (the openGym loop)
- [+][P1] **Hirz Score 0–100** per person, with pillar sub-scores and coverage % (Section 8).
- [N][P1] Score history chart, year-long activity heatmap, streaks.
- [N][P1] **Weekly plan**: auto-generated prioritized tasks (≤ 5/week); each shows estimated minutes and expected score gain.
- [N][P2] Household score.
- [N][P3] Programs (guided multi-week plans): *Lock down your email in 30 min*, *Password manager migration*, *Family baseline*, *Journalist/activist hardening*, *Freelancer hygiene*.
- [N][P3] Achievements/badges (opt-out).

### 2.5 Guided checklist & threat profiles
- [C][P1] Personal security checklist (devices, browsing, messaging, social, finance, physical) **seeded from Lissy93/personal-security-checklist YAML (MIT) with attribution**, stored in `data/checklist/`, translatable.
- [+][P1] Items linked to automated checks auto-tick when a check confirms them.
- [+][P1] Three base threat profiles selectable at onboarding: *Everyday*, *Elevated* (public figure, freelancer handling client data), *High-risk* (journalist, activist). Profiles change applicable items and pillar weights.
- [+][P3] Custom profiles and per-item weight overrides.

### 2.6 Home network (requires Hirz Agent)
- [N][P2] **Hirz Agent** (Go binary / container with host networking) for LAN discovery: devices (ARP, mDNS, SSDP), vendor (OUI), hostname, open ports (top ~100 TCP), new-device alerts, trusted/untrusted marking.
- [N][P2] External exposure of the home public IP: open ports reachable from outside (via the agent asking a user-configured external vantage, or a manual "check from outside" mode documented clearly), UPnP-opened port mappings (IGD query), router admin exposed.
- [N][P2] Router checks: UPnP enabled, WPS enabled, DNS servers, default-credential risk (vendor/model list only — no login attempts), firmware age (manual input).
- [N][P2] **Wi-Fi security check**: encryption (WPA3/WPA2/WEP/open), WPS, IoT devices on the main network instead of a guest/VLAN network (heuristic by vendor).
- [N][P3] Self-hosted services check: TLS, exposed admin panels, outdated images — Docker inspection only through a read-only socket proxy (e.g. tecnativa/docker-socket-proxy with containers/images read only).
- Scans run **only against CIDRs and IPs explicitly registered** by a household admin, with a consent screen; the agent refuses anything else.

### 2.7 Domains & web
- [C][P2] Owned domains: registration expiry (RDAP), registrar lock, DNSSEC, TLS cert expiry & config, SPF/DKIM/DMARC/MTA-STS/TLS-RPT, CAA, dangling CNAMEs (takeover risk), security.txt, HSTS.
- [C][P2] Alerts before domain and certificate expiry (60/30/7/1 days).
- [N][P2] **Lookalike / phishing domain monitoring**: dnstwist-style permutations (homoglyph incl. IDN, bitsquatting, typo, TLD swap) for owned domains and optionally for the user's critical providers; resolve and alert on newly registered permutations with A/MX records.

### 2.8 Devices
- [N][P3] Device check-in via agent (Linux/Windows/macOS): OS version & pending updates, disk encryption, firewall, screen lock, auto-updates.
- [N][P3] Manual device entries for phones/tablets with guided checks.

### 2.9 Connected apps & data exposure
- [N][P3] Guided review of OAuth-connected apps (Google, Microsoft, GitHub, Meta, Apple, X) with deep links; optional client-side parsing of Google Takeout; GitHub API via user-provided token (authorized apps/installations where the API allows).
- [C/+][P3] Data broker exposure: curated broker list per country (`data/brokers/`) with opt-out links and **generated GDPR / CCPA / other-law deletion request letters**; track status and follow-up reminders. (Mozilla Monitor Plus shut down in Dec 2025 — Hirz does this free and self-serve.)

### 2.10 Family / household mode
- [N][P2] Household with roles: admin, member, dependent. Admin sees scores, findings summaries and tasks — never secrets or plaintext identifiers unless the member shares them.
- [N][P2] Email/link invites, member self-service imports, admin "assist session" checklists for less technical members.
- [N][P2] Shared household accounts (router, ISP, streaming, utilities) with an owner.
- [N][P2] Cross-member reuse detection via household HMAC key (Section 5.1).

### 2.11 Alerts & notifications
- [P1] Channels: email (SMTP), ntfy, generic webhook, Telegram.
- [P2] Gotify, Discord, Slack, Matrix; Apprise-compatible URL scheme for all.
- [P2] Quiet hours, weekly digest, severity thresholds, per-channel routing.

### 2.12 Reports, emergency kit, legacy, export
- [C/+][P2] PDF/HTML posture report (personal or household).
- [N][P2] **Emergency kit**: printable sheet of where recovery codes/hardware keys are kept (locations, not secrets) + recovery runbook per critical account.
- [P1] Full data export (JSON) and delete-everything (account and household).
- [N][P3] **Digital legacy / emergency access**: trusted contact(s) receive the emergency kit (never secrets) after a configurable inactivity period, with multiple warnings to the owner (dead man's switch). Vendor-neutral equivalent of Google Inactive Account Manager / Bitwarden Emergency Access.

### 2.13 Platform
- [P0] PWA (installable, offline read-only), responsive, dark/light.
- [P0] i18n from day one: **English + Arabic (RTL)**; ICU messages; locale-aware dates/numbers (incl. Arabic numerals option).
- [P0] Auth: **passkeys (WebAuthn) first**, password + TOTP fallback (needed when Hirz is reached over plain-HTTP LAN, where WebAuthn is unavailable). [P3] OIDC (Authelia, Authentik, Keycloak).
- [P1] REST API + OpenAPI spec, personal API tokens (scoped).
- [P2] **CLI** (`hirz login`, `hirz import <file>`, `hirz sync bitwarden|keepassxc|1password`, `hirz score`, `hirz scan domain`). `sync` runs the vendor CLI (`bw`, `keepassxc-cli`, `op`) **on the user's machine**, analyzes locally with `packages/analysis`, and pushes derived facts only; schedulable via cron/systemd timer. Never runs on the server.
- [P1] **Hirz self-audit ("Hirz health")**: served over TLS? exposed to the internet? master key backed up (user confirmation)? backups configured and last restore test passed? running latest version (if opt-in update check)?
- [P1] **Encrypted backups**: scheduled `age`-encrypted snapshots of DB + config to a local path or S3-compatible storage; restore command; restore test job.
- [P1] Demo mode with seeded fake data (`HIRZ_DEMO_MODE=true`, read-only, resets nightly).
- [N][P4] MCP server (read-only scope) so an AI assistant can read posture and suggest tasks.
- [N][P4] **Pro / MSP mode**: multiple client workspaces (small offices, families) with branded PDF reports — the realistic revenue path (hosted or paid support).
- [P4] Browser extension (flag logins on sites without 2FA / with available passkeys), mobile companion, Helm chart, provider plugin interface.

---

## 3. Non-goals (v1)
- Not a password manager, not a 2FA authenticator (link to Vaultwarden / 2FAuth / Aegis / 2FAS instead).
- No credit monitoring, insurance, SSN monitoring.
- No scanning of assets the user doesn't own/register; no brute forcing; no login attempts; no dark-web scraping.
- No paid automated data-broker removal.
- No telemetry.

---

## 4. Tech stack (decided)

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (Node 22 LTS) everywhere except the agent | One language, shared schemas |
| Monorepo | pnpm workspaces + Turborepo | |
| Web app | React 19 + Vite + TanStack Router + TanStack Query + `vite-plugin-pwa` | Fast PWA |
| UI | Tailwind CSS v4 (logical properties for RTL) + shadcn/ui (Radix) + lucide; Recharts for charts; React Flow for the blast-radius graph | |
| API | Fastify 5 + Zod (`fastify-type-provider-zod`) → OpenAPI via `@fastify/swagger` | |
| DB | SQLite (default, WAL) via Drizzle ORM (`better-sqlite3`); Postgres optional with the same schema | Single-folder data |
| Jobs | DB-backed queue + cron scheduler in-process (custom table-based queue for SQLite; `graphile-worker` when on Postgres) behind one interface; optional separate worker process | No Redis |
| Crypto | `libsodium-wrappers-sumo` (server/CLI), WebCrypto + libsodium WASM (browser) | XChaCha20-Poly1305, Argon2id, HMAC |
| Auth | `@simplewebauthn/server` + `/browser` (incl. PRF extension), `otplib`, `openid-client` | |
| Password analysis | `@zxcvbn-ts/core` + language packs in a Web Worker | |
| PDF | Server-side HTML → PDF with Playwright Chromium in a separate optional `reports` container (keeps main image small); fallback HTML export | |
| Email | Nodemailer (SMTP) | |
| Agent | Go 1.23+, static binary + container image; mTLS-or-token over HTTPS to server | Raw sockets/ARP |
| i18n | `i18next` + `i18next-icu` | |
| Tests | Vitest, Playwright, Go test; MSW for HTTP mocks | |
| Packaging | Docker multi-arch (amd64/arm64), `docker-compose.yml`; Helm later | |
| CI | GitHub Actions: lint, typecheck, unit, e2e, build images, CodeQL, Trivy, gitleaks, SBOM (syft), cosign signing, Renovate | |
| Docs | VitePress in `apps/docs` | |

---

## 5. Security model (non-negotiable)

### 5.1 Client-side key hierarchy and zero-knowledge import
Hirz needs a secret the **server never sees** so that password-derived values can't be brute-forced offline from the database.

- **Client Secret (CS)**: obtained via the **WebAuthn PRF extension** of the user's passkey when supported; otherwise from a user **analysis passphrase** stretched with Argon2id (salt stored server-side, params: m=64MiB, t=3, p=1). Set during first import, never sent to the server.
- **Personal Reuse Key** = HKDF(CS, "hirz-reuse-v1").
- **Household Reuse Key (HRK)**: random 32 bytes created by the household admin's client; stored on the server only **wrapped** under each member's CS-derived wrapping key (X25519 sealed box per member, exchanged at invite acceptance). The server cannot unwrap it.
- The CLI derives the same CS (PRF via platform authenticator is not available in CLI → CLI uses the analysis passphrase or a device-bound key file enrolled from the web UI).

Import flow:
1. The vault export is parsed **in the browser** inside a Web Worker (or locally by the CLI). The file is never uploaded.
2. For each entry the client computes and sends only **derived facts**:
   - `domain` (eTLD+1 via Public Suffix List), `username_bidx` (HMAC with personal key; plaintext username only if the user opts in, encrypted), `url_insecure`
   - `strength` (0–4), `crack_bucket`, `length_bucket`
   - `pwned_count`: client sends the 5-char SHA-1 prefix to the server proxy `/api/v1/pwned/range/:prefix` (default; keeps CSP strict) which forwards with padding and caches; suffix matching happens in the client
   - `reuse_group` = HMAC-SHA256(personal reuse key, password) truncated to 96 bits; `household_reuse_tag` = HMAC(HRK, password) truncated to 96 bits (family mode only)
   - `has_totp`, `has_passkey`, `pw_modified_at`
3. Plaintext buffers are zeroed/dropped after processing; the UI explains this and links to the code.
4. Tests assert no plaintext fixture password (or its unsalted SHA-1/SHA-256) ever appears in any request payload, log line, or DB row.

### 5.2 Data at rest
- Envelope encryption: per-user Data Encryption Key (DEK) encrypts sensitive columns (identifiers, usernames, notes, scan results, provider API keys) with XChaCha20-Poly1305 + AAD (table, column, row id). DEKs are wrapped by a Key Encryption Key from `HIRZ_MASTER_KEY` (file/env/Docker secret; generated on first run; UI forces the admin to confirm it's backed up). **Losing the master key = losing data**; say so in setup and docs.
- Blind indexes (HMAC with a separate server key) for lookups/dedup.
- **Monitoring vs. privacy (explicit trade-off):** background breach monitoring requires the server to read monitored identifiers. Identifiers marked "monitor" are decryptable by the server; identifiers not monitored can be stored in **client-only mode** (encrypted under CS), in which case checks run only while the user is logged in and unlocked. The UI makes this choice clear per identifier.
- Key rotation commands for master key and blind-index key.

### 5.3 Application security
- Passkeys default. WebAuthn needs a secure context and a stable origin → `HIRZ_PUBLIC_URL` is required; RP ID derived from it; documented reverse-proxy setups.
- Sessions: HttpOnly, Secure (when HTTPS), SameSite=Lax (needed for OIDC callbacks), rotating session IDs, idle + absolute timeouts; CSRF tokens on state-changing requests; rate limiting and progressive backoff on auth; re-auth required for export, delete, key operations, member management.
- Strict CSP (no inline scripts/styles), Trusted Types, COOP/COEP, Referrer-Policy no-referrer, HSTS when behind TLS.
- Outbound HTTP only through one egress module with a provider allowlist, timeouts, and SSRF protection (block private/link-local ranges for any user-supplied hostname, except agent-registered LAN targets which only the agent touches).
- Input validation with Zod on every endpoint; file parsing only client-side; size limits.
- Audit log (append-only table, hash-chained) for login, import, export, delete, member and key operations.
- Family admin can't read member secrets/plaintext identifiers; dependents' data visible to admins by design and disclosed.
- Agent: per-agent token (hashed at rest), optional mTLS; server-signed job instructions; agent enforces registered CIDRs locally as well.
- Containers: non-root, read-only root FS, `no-new-privileges`, all capabilities dropped (agent adds only `NET_RAW`, `NET_ADMIN` if needed).
- Supply chain: lockfiles, pinned base images by digest, signed images, SBOM, provenance; minimal dependencies in the crypto/analysis path.
- `SECURITY.md`, `docs/threat-model.md` (STRIDE: assets, trust boundaries, abuse cases incl. "malicious household admin" and "stolen DB file"), responsible disclosure.

### 5.4 Privacy disclosures
A Settings → Privacy page lists every external provider, what is sent (e.g. "full email to HIBP", "5-char hash prefix to Pwned Passwords", "email to infostealer provider"), and a toggle for each. Nothing external is called before the user enables it during onboarding.

---

## 6. Architecture

```
┌──────────────── Browser (PWA) ────────────────┐
│ React UI · Web Worker: importers, zxcvbn,      │
│ SHA-1 prefix/suffix match, HMAC (CS via PRF)   │
└───────────────┬───────────────────────────────┘
                │ HTTPS (session cookie, CSRF)
┌───────────────▼───────────────────────────────┐
│ hirz-server (Fastify)                          │
│ API · Auth · Findings engine · Scoring/planner │
│ Scheduler + job queue · Notifier · Egress      │
│ Provider adapters · Backup manager             │
└──────┬─────────────────────────┬───────────────┘
       │ SQLite/PG (encrypted    │ allowlisted egress
       │ columns) on /data       ▼
       ▼                    External providers
  hirz-reports (optional, PDF)
                ▲ HTTPS + agent token / mTLS
┌───────────────┴───────────────┐      ┌─────────────────────┐
│ hirz-agent (Go, host network) │      │ hirz CLI (user's PC)│
│ LAN, Wi-Fi, ports, device     │      │ import / sync       │
└───────────────────────────────┘      └─────────────────────┘
```

---

## 7. Repository layout

```
hirz/
├─ apps/
│  ├─ web/            # React PWA
│  ├─ server/         # Fastify API + scheduler/worker
│  ├─ cli/            # hirz CLI
│  ├─ reports/        # optional PDF renderer service
│  └─ docs/           # VitePress docs site
├─ agent/             # Go agent (own go.mod)
├─ packages/
│  ├─ shared/         # Zod schemas, types, constants, error codes
│  ├─ crypto/         # envelope encryption, blind index, key hierarchy
│  ├─ importers/      # vault parsers (browser + node), fixtures
│  ├─ analysis/       # zxcvbn wrapper, k-anon, HMAC reuse
│  ├─ findings/       # rules: facts → findings
│  ├─ scoring/        # pure scoring + task planner
│  ├─ providers/      # breach, infostealer, 2FA/passkey datasets, RDAP
│  ├─ checks/         # DNS/TLS/email-auth/lookalike checks
│  ├─ notify/         # channel adapters
│  ├─ db/             # Drizzle schema + migrations (SQLite & PG)
│  └─ i18n/           # en, ar catalogs
├─ data/
│  ├─ checklist/      # from Lissy93 (MIT, attributed)
│  ├─ playbooks/      # remediation playbooks (YAML, i18n keys)
│  ├─ critical-domains.yml
│  ├─ brokers/        # per-country broker lists + letter templates
│  └─ programs/       # program definitions
├─ docker/            # Dockerfiles, compose files, examples (Traefik/Caddy)
├─ docs/              # threat model, ADRs, third-party licenses
├─ e2e/               # Playwright
└─ .github/workflows/
```

---

## 8. Scoring algorithm

Deterministic and explainable: every point traces to a finding. Pure functions in `packages/scoring` with exhaustive unit tests and golden-file tests.

**Pillars & default weights (Everyday profile, sum = 100):**

| Pillar | Weight | Inputs |
|---|---|---|
| Critical accounts | 25 | 2FA strength, phishing-resistant method, backup key, recovery set & drilled, no SMS SPOF |
| Passwords | 20 | breached, reused, weak, stale, insecure URL, changed-since-breach |
| Identity exposure | 15 | unresolved breaches, infostealer hits, "service breached" open tasks |
| 2FA coverage | 15 | accounts with 2FA where supported, tier-weighted |
| Checklist | 10 | applicable items completed, weighted |
| Network & domains | 10 | risky open ports, unknown devices, Wi-Fi config, expiring certs/domains, email auth, lookalikes |
| Devices | 5 | updates, encryption, lock, firewall |

**Pillar formula:** `pillar = 100 × (1 − min(1, Σ penalty_i / cap_pillar))`, where each finding has a penalty = `severity_weight × tier_multiplier` (tier: critical 3, high 2, normal 1) and `cap_pillar` normalizes by the number of items in scope (e.g. passwords: `cap = Σ tier_multiplier over all entries`). Exact per-finding weights live in `packages/scoring/weights.ts` and are documented in the UI ("why this score").

- **Total** = Σ(weight × pillar) / Σ(weights of pillars with data). Pillars with no data are excluded; UI shows **coverage %** (share of total weight that has data) next to the score.
- 2FA strength factor: none 0, SMS 0.3, email 0.4, TOTP/push 0.8, passkey/hardware key 1.0; best method counts, but an enabled SMS fallback on a critical account caps it at 0.6.
- Breach severity by data class: passwords 1.0, infostealer/session 1.0, government IDs 1.0, security Q&A 0.9, phone 0.5, address 0.4, email-only 0.2. Resolved breaches stop counting; unresolved ones never decay.
- Threat profiles multiply weights (e.g. High-risk: critical accounts ×1.4, devices ×1.6) then renormalize.
- **Task planner:** each open finding → candidate task with `risk_reduction` (score delta if fixed, computed by re-scoring) and `effort_minutes` (from playbook). Weekly plan = top by `risk_reduction / effort`, ≤ 5 tasks, at least one critical-account task if any exists, no more than 2 tasks of the same kind. Unfinished tasks roll over.
- Streak = consecutive weeks with ≥ 1 completed task. Heatmap counts completed tasks + resolved findings per day.

---

## 9. Data model (Drizzle, abbreviated)

Identity & auth
- `users` (id, display_name, locale, timezone, threat_profile, dek_wrapped, cs_salt, cs_mode: prf|passphrase|none, created_at, last_active_at, settings_json)
- `webauthn_credentials` (id, user_id, credential_id, public_key, counter, transports, prf_supported, name, created_at)
- `password_credentials` (user_id, hash_argon2id, totp_secret_enc, recovery_codes_hash[])
- `sessions`, `api_tokens` (id, user_id, name, scopes, token_hash, last_used_at, expires_at), `cli_devices` (id, user_id, name, public_key, last_seen)

Household
- `households` (id, name, created_at) · `household_members` (household_id, user_id, role: admin|member|dependent, hrk_wrapped)
- `invites` (id, household_id, email_enc, token_hash, role, expires_at, accepted_at)

Identities & breaches
- `identities` (id, user_id, type: email|phone|username, value_enc, value_bidx, storage: server|client_only, monitor: bool, verified_at)
- `breaches` (id, provider, provider_key, name, domain, breach_date, added_date, data_classes json, flags json, description)
- `identity_breaches` (id, identity_id, breach_id, first_seen, status: open|acknowledged|resolved, resolved_at)
- `infostealer_hits` (id, identity_id, provider, observed_at, details_enc, status)

Accounts & credentials
- `accounts` (id, user_id, household_id NULL for shared, domain, label, identity_id, tier, twofa_methods json, has_passkey, sms_fallback, recovery json, status: active|dormant|deleted, last_reviewed_at, notes_enc, source)
- `recovery_edges` (from_account_id or identity_id, to_account_id, kind: reset_email|reset_phone|sso) — derived + manual
- `security_keys` (id, user_id, kind: hardware|passkey_provider, label, model, location_label, added_at) · `key_enrollments` (key_id, account_id)
- `recovery_drills` (id, account_id, due_at, completed_at, result json)
- `vault_imports` (id, user_id, source_type, via: web|cli, imported_at, entry_count, summary_json)
- `vault_entries` (id, import_id, account_id, domain, username_bidx, strength, crack_bucket, length_bucket, pwned_count, reuse_group, household_reuse_tag, url_insecure, has_totp, has_passkey, pw_modified_at)

Datasets (cached, synced)
- `ds_twofa_sites` (domain, methods json, doc_url, recovery_url) · `ds_passkey_sites` (domain, type, doc_url) · `ds_deletion_links` (domain, url, difficulty) · `ds_meta` (dataset, version, synced_at, license)

Progress
- `checklist_items` (id, section, key, weight, profiles json, auto_check_key) · `checklist_progress` (user_id, item_id, state: todo|done|na, updated_at)
- `findings` (id, owner_type: user|household, owner_id, pillar, kind, severity, subject_type, subject_id, details_json, status: open|snoozed|resolved|ignored, first_seen, last_seen, resolved_at, snoozed_until)
- `tasks` (id, user_id, finding_id, playbook_key, params_json, effort_minutes, risk_reduction, week_start, status, completed_at)
- `program_enrollments` (user_id, program_key, started_at, step, completed_at)
- `score_snapshots` (owner_type, owner_id, date, total, pillars_json, coverage)
- `achievements` (user_id, key, earned_at)

Network, domains, devices
- `networks` (id, household_id, name, cidrs json, public_ip_enc, consent_at, consent_by)
- `agents` (id, household_id, name, token_hash, cert_fingerprint, version, last_seen)
- `net_devices` (id, network_id, mac_bidx, mac_enc, ip, vendor, hostname, first_seen, last_seen, trusted, open_ports json)
- `wifi_observations` (id, network_id, ssid_enc, security, wps, observed_at)
- `domains` (id, owner_type, owner_id, name, checks_json, last_checked_at, expires_at, cert_expires_at)
- `lookalike_hits` (id, domain_id, candidate, technique, records json, first_seen, status)
- `endpoints` (id, user_id, agent_id NULL, name, os, posture json, last_seen)

Exposure, legacy, ops
- `broker_requests` (id, user_id, broker_key, law, sent_at, status, follow_up_at)
- `legacy_settings` (user_id, inactivity_days, warnings json, enabled) · `legacy_contacts` (id, user_id, name, email_enc, verified_at)
- `notification_channels` (id, owner_type, owner_id, type, url_enc, min_severity, quiet_hours json, enabled) · `notifications_log`
- `provider_settings` (provider, enabled, api_key_enc, rate_limit json)
- `backups` (id, started_at, finished_at, target, size, status, checksum, restore_tested_at)
- `jobs` (queue) · `audit_log` (id, actor, action, target, ip_hash, at, prev_hash, hash)
- `workspaces` (P4, MSP)

---

## 10. API surface (REST, `/api/v1`, OpenAPI generated)

- **Setup/health:** `GET /setup/status`, `POST /setup`, `GET /health` (liveness), `GET /admin/self-audit`
- **Auth:** `POST /auth/passkey/register/{options,verify}`, `POST /auth/passkey/login/{options,verify}`, `POST /auth/password/login`, `POST /auth/totp/{enroll,verify}`, `GET /auth/oidc/{login,callback}`, `POST /auth/logout`, `POST /auth/reauth`
- **Me:** `GET/PATCH /me`, `PUT /me/client-secret` (salt/mode only), `GET /me/export`, `DELETE /me`, sessions & API tokens CRUD, `POST /cli/devices` (enroll)
- **Households:** CRUD, members CRUD, `POST /households/:id/invites`, `POST /invites/:token/accept`, `PUT /households/:id/members/:uid/hrk`
- **Identities:** CRUD, `POST /identities/:id/check`
- **Breaches:** `GET /breaches?status=`, `PATCH /identity-breaches/:id`, `GET /infostealer-hits`, `PATCH /infostealer-hits/:id`
- **Imports:** `POST /imports` (derived facts only; strict schema rejects unknown fields), `GET /imports`, `GET /imports/:id/diff/:otherId`
- **Pwned proxy:** `GET /pwned/range/:prefix` (`^[0-9A-F]{5}$` only, cached 24h)
- **Accounts:** CRUD, `GET /accounts/graph`, `GET /accounts/sms-spof`, security keys CRUD + enrollments, `GET /drills`, `POST /drills/:id/complete`
- **Checklist:** `GET /checklist`, `PUT /checklist/:itemId`
- **Findings & tasks:** `GET /findings`, `PATCH /findings/:id` (resolve/snooze/ignore), `GET /tasks/week`, `PATCH /tasks/:id`, `GET /programs`, `POST /programs/:key/enroll`
- **Score:** `GET /score`, `GET /score/history`, `GET /score/explain`, `GET /households/:id/score`
- **Network:** networks CRUD (consent required), `POST /agents` (create, returns one-time token), `POST /agent/v1/report` (agent auth), `GET /agent/v1/jobs` (agent auth), devices list/patch (trust)
- **Domains:** CRUD, `POST /domains/:id/check`, `GET /domains/:id/lookalikes`
- **Devices:** endpoints CRUD, `POST /agent/v1/posture`
- **Exposure:** `GET /brokers?country=`, broker requests CRUD, `GET /broker-requests/:id/letter`
- **Legacy:** `GET/PUT /legacy`, contacts CRUD, `POST /legacy/contacts/:id/verify`
- **Notifications:** channels CRUD, `POST /notifications/test`
- **Reports:** `GET /reports/posture.{pdf,html}`, `GET /reports/emergency-kit.{pdf,html}`
- **Admin:** `GET /admin/jobs`, `POST /admin/jobs/:id/retry`, `GET /admin/audit`, backups list/run/restore-test, providers settings, datasets status

Errors: RFC 9457 problem+json with stable error codes (i18n keys).

---

## 11. Background jobs
| Job | Schedule | Notes |
|---|---|---|
| `breach-catalog-sync` | daily | HIBP `/breaches` (free); triggers **service-breached matching** against account domains |
| `breach-check` | daily per monitored identity | provider rate-limit aware, jittered |
| `infostealer-check` | weekly per opted-in identity | |
| `datasets-sync` | weekly | 2FA, passkeys, deletion links, brokers, PSL, OUI |
| `domain-check` / `cert-expiry` | daily | RDAP, DNS, TLS |
| `lookalike-scan` | daily per domain | new registrations only alert |
| `agent-offline` | hourly | alert if agent silent > 24h |
| `drill-scheduler` | daily | creates due drills/tasks |
| `legacy-inactivity` | daily | warnings then release |
| `score-snapshot` | nightly | per user and household |
| `weekly-plan` | Monday 06:00 user TZ | |
| `digest` | weekly | |
| `broker-followup` | daily | reminders |
| `backup` / `restore-test` | daily / monthly | |
| `cleanup` | daily | expired sessions, invites, old notification logs |

All jobs idempotent, retried with exponential backoff, dead-letter visible in admin UI, and safe to run concurrently (DB locks).

---

## 12. UI / UX

**Screens:** Setup wizard · Dashboard (score ring + coverage, pillar bars, this week's tasks, recent alerts, heatmap, streak) · Passwords (grouped issues) · Identities & breaches · Accounts (table, SMS SPOF, keys, drills, blast-radius graph) · Checklist · Network (devices, ports, Wi-Fi, agent status) · Domains (checks, lookalikes) · Devices · Exposure (brokers, connected apps) · Family · Programs · Reports & emergency kit · Legacy · Settings (profile, security, privacy/providers, notifications, backups, data) · Admin (jobs, audit, self-audit).

**Principles:** calm, non-alarmist copy; every finding has *what happened*, *why it matters*, *how to fix* (steps + deep link to the site's security page from 2fa.directory) and *mark as fixed*; one primary action per screen; WCAG 2.2 AA; keyboard-first; RTL verified on every screen (mirrored icons where directional); empty states teach; no dark patterns in gamification.

**Onboarding (< 5 min to first score):** admin + passkey → back up master key confirmation → choose providers (privacy page) → add main email → pick threat profile → optional vault import → score + first weekly plan.

---

## 13. Configuration (env)
`HIRZ_PUBLIC_URL` (required), `HIRZ_MASTER_KEY_FILE` / `HIRZ_MASTER_KEY`, `HIRZ_DATA_DIR` (/data), `HIRZ_DB_URL` (sqlite default / postgres://), `HIRZ_PORT`, `HIRZ_TRUST_PROXY`, `HIRZ_SMTP_*`, `HIRZ_OIDC_*`, `HIRZ_DEMO_MODE`, `HIRZ_LOG_LEVEL`, `HIRZ_REPORTS_URL`, `HIRZ_BACKUP_*`, `HIRZ_UPDATE_CHECK` (default false). All validated with Zod at boot; app refuses to start on invalid config with a clear message. Provider API keys are set in the UI (encrypted), not env, except for automation.

---

## 14. Operations
- **Upgrades:** automatic, forward-only migrations at boot with a pre-migration backup; semantic versioning; release notes flag breaking changes.
- **Backups/restore:** `hirz-server backup` / `restore` commands; restore test job.
- **Observability:** structured JSON logs (pino) with secret redaction; `/health`; optional Prometheus `/metrics` (off by default).
- **Resource target:** runs on Raspberry Pi 4 (2 GB) with SQLite; idle RAM < 200 MB for server.
- **Deployment examples:** compose with Caddy (auto-TLS), Traefik labels, Nginx Proxy Manager; Unraid template; Proxmox LXC notes.

---

## 15. Quality bar
- Coverage: ≥ 90% for `crypto`, `analysis`, `importers`, `findings`, `scoring`; ≥ 70% overall; Go agent ≥ 70%.
- Importer fixtures for every format (synthetic only); property-based tests for parsers (fast-check).
- Security tests: payload-leak tests (5.1), authz matrix tests (every endpoint × role incl. household admin vs member data), CSRF/rate-limit tests, SSRF tests for egress.
- Playwright e2e: onboarding, import, breach flow, service-breached alert, family invite + HRK, weekly plan, RTL visual snapshots, PWA install.
- Lighthouse PWA/accessibility ≥ 90; web bundle budget (initial JS < 250 KB gz); dashboard API p95 < 200 ms on Pi 4.
- Strict TS, ESLint + Prettier, golangci-lint, conventional commits, changesets.

---

## 16. Build phases (work in this order)

Every phase ends with: tests green, `docker compose up` works on a clean machine, docs + CHANGELOG updated, a demo of the "done when" criteria. Commit after each logical step.

### Phase 0 — Foundation (week 1)
- Monorepo, CI, Docker multi-stage, compose (+ Caddy example), Zod config.
- `packages/crypto` (envelope encryption, blind index, key hierarchy incl. PRF/passphrase CS) with tests.
- DB schema core (users, auth, sessions, audit) + migrations for SQLite and PG.
- Auth: setup wizard, master-key backup confirmation, passkeys (+ PRF detection), password + TOTP fallback, sessions, re-auth, audit log.
- Web shell: layout, routing, theme, i18n en/ar + RTL, PWA manifest, error/problem handling.
- **Done when:** fresh `docker compose up` → create admin with passkey in Arabic or English; data survives restart; audit log records it.

### Phase 1 — MVP (weeks 2–5)
1. Egress module + provider settings + privacy page.
2. Identities; breach providers (HIBP w/ key, XposedOrNot); catalog sync; **service-breached matching**; playbooks.
3. Importers (Bitwarden, Chrome/Edge/Brave, Firefox, 1Password, KeePassXC, Apple, Proton Pass) in a Web Worker; zero-knowledge payload; pwned proxy; personal reuse HMAC; dedupe.
4. Account inventory from imports; tiers; 2FA/passkey datasets; critical-account checklist; **SMS SPOF report**.
5. Findings engine, scoring + explain, task planner, weekly plan, score history, heatmap, streaks.
6. Checklist (Lissy93 seed) + 3 threat profiles.
7. Notifications: email, ntfy, webhook, Telegram.
8. Export/delete-everything, **self-audit page**, **encrypted backups + restore test**.
9. Demo mode.
- **Done when:** a user imports a vault and sees breached/reused/weak/2FA findings, gets a score with explanation and a 5-task weekly plan; a seeded new breach on one of their account domains triggers a "service breached" ntfy alert; backup + restore round-trip passes.

### Phase 2 — Household, network, domains, depth (weeks 6–9)
- Family mode: invites, roles, HRK distribution, household score, shared accounts, cross-member reuse.
- CLI: login/enroll, import, `sync` for bw/keepassxc-cli/op with scheduling docs.
- Remaining importers + generic CSV mapper; re-import diffing.
- Security key inventory, recovery fire drills.
- Infostealer provider; phone exposure; HIBP domain search.
- Go agent: enroll, LAN discovery, ports, Wi-Fi checks, router checks, UPnP, new-device alerts, offline alerts.
- Domains: RDAP/DNS/TLS/email-auth checks, expiry alerts, lookalike monitoring.
- All notification channels, digest, quiet hours; PDF/HTML reports; emergency kit.
- **Done when:** household admin sees members' scores without their secrets; cross-member reuse detected; new LAN device and a domain expiring in 30 days both alert; CLI scheduled sync updates findings without the server ever receiving plaintext.

### Phase 3 — Breadth (weeks 10–13)
- Blast-radius graph; Takeout/history import; dormant accounts + deletion links; email compartmentalization score.
- Device posture via agent + manual devices; self-hosted services check via socket proxy.
- Connected-apps review; data broker module with letters and follow-ups.
- Username exposure (own handles); programs; achievements; custom profiles; OIDC.
- Digital legacy / emergency access.
- **Done when:** every Section 2 item tagged P1–P3 works end-to-end with tests and docs.

### Phase 4 — Ecosystem (later)
- Pro/MSP workspaces + branded reports; MCP server (read-only); browser extension; mobile companion; Helm chart; provider plugin interface; community translations.

---

## 17. Launch checklist
- README: GIF/screenshots, 30-second pitch, comparison table vs Aura / Mozilla Monitor / Bitwarden reports / 1Password Watchtower / HIBP, one-command install, "Why trust Hirz with my vault?" section.
- Public demo with fake data.
- Docs: install on Pi, Unraid, Proxmox LXC, TrueNAS, behind Caddy/Traefik/NPM; provider setup (HIBP key, XposedOrNot); threat model; FAQ.
- Security: threat model published, invite external review, signed images, SBOM.
- Launch: r/selfhosted, r/privacy, Show HN, lobste.rs, Arabic tech communities; awesome-selfhosted / awesome-privacy PRs.
- Roadmap, changelog, Discord/Matrix, GitHub Discussions, CONTRIBUTING, CODE_OF_CONDUCT, issue templates.

---

## 18. Instructions for Claude Code
1. Start with Phase 0. Work strictly phase by phase; do not start a phase until the previous "done when" is demonstrated.
2. Record significant decisions or deviations as ADRs in `docs/adr/NNNN-title.md` before implementing them.
3. Small, pure, tested modules; providers/importers/checks/notifiers behind interfaces with mock implementations.
4. Never log, persist, or transmit plaintext passwords, vault files, API keys, tokens, or the Client Secret. Add a test for every such invariant.
5. Synthetic fixtures only. Never call real external APIs in tests (use MSW / Go httptest).
6. Verify licenses/terms of every external dataset and API (2fa.directory, passkeys dataset, deletion links, broker lists, Lissy93 checklist, HIBP, XposedOrNot, infostealer provider, PSL, OUI) and record them in `docs/third-party.md`; if a license forbids redistribution, fetch at runtime instead of bundling.
7. Every UI string added with both English and Arabic in the same commit; check RTL.
8. Authorization check on every endpoint, covered by the authz matrix test.
9. At the end of each phase: full test suite, Docker build, e2e, update README/CHANGELOG/docs, then report what was built, what's next, and any open risks.
