# Changelog

All notable changes are documented here. Format: [Keep a Changelog](https://keepachangelog.com/),
versioning: SemVer.

## [Unreleased]

### Added

- README: a 30-second pitch, screenshots from demo mode (`scripts/screenshots.ts` regenerates them) and a
  comparison with Aura, Mozilla Monitor, Bitwarden reports, 1Password Watchtower and HIBP.
- `ROADMAP.md`: what is next, what waits on outside providers, and what is not planned.

### Fixed

- The passwords page no longer says findings and the score "arrive in the next release"; it points to
  Findings instead.

## [0.1.0] - 2026-12-05 (pre-release)

First public release: Phases 0–4 of `PLAN.md`. Early software, not yet externally security-audited.

### Added

- Project docs: CONTRIBUTING, Code of Conduct, issue and PR templates, an expanded SECURITY policy
  (private reporting, timelines, image verification), install guides for Raspberry Pi, Unraid, Proxmox
  LXC and TrueNAS SCALE plus a reverse-proxy guide (Caddy, Traefik, Nginx Proxy Manager)
  (`docs/install/`), breach provider setup (`docs/providers.md`), an FAQ, and "Why trust Hirz with my
  vault?" (`docs/why-trust.md`).

### Security

- Runtime images on distroless Debian 13; nodemailer 10.1.4; minimum versions for vulnerable transitive
  dev dependencies (ADR 0057).
- CI and release builds no longer emit BuildKit provenance, which embedded the GitHub event payload
  including the pusher's email address. Releases use GitHub build-provenance attestations instead
  (ADR 0058).

- Mobile companion (ADR 0048, `docs/mobile.md`): Web Push as a notification channel for the installed
  app on phones and desktops. VAPID (RFC 8292) and end-to-end payload encryption (RFC 8291) with
  node:crypto only; a `webpush` provider limited to the Google, Mozilla and Apple push services, off by
  default; a service-worker handler that shows the alert and opens Hirz on tap.

- Browser extension (ADR 0047, `docs/extension.md`): Manifest V3 for Chrome/Edge and Firefox. With a
  read-only API token it downloads a digest (`GET /api/v1/extension/digest`: 2FA/passkey directories and
  the user's account domains, tiers and 2FA in use) and flags, locally, tracked accounts without 2FA or
  without a passkey where the site supports one. Page addresses never leave the browser.

- Pro / MSP mode (ADR 0046, `docs/msp.md`): instance branding (name, contact, accent, PNG/JPEG logo) on
  printed reports; client workspaces created by the operator without joining, with a first-admin invite
  only until the client has an admin; a consented, audited, aggregate-only client overview (score, trend,
  open issues by severity, top issue kinds) and a printable branded client report.

- Community translations (ADR 0045, `docs/translating.md`): languages are listed in one registry;
  community languages may be partial and fall back to English per message; every catalog is checked for
  unknown keys, empty strings and ICU arguments; Settings shows a community language's coverage;
  `pnpm i18n:status [missing <code>]` reports coverage and exports what is left to translate.

- Provider plugins (ADR 0044, `docs/plugins.md`): a breach lookup service described by a JSON manifest in
  `HIRZ_PLUGIN_DIR` becomes provider `plugin:<id>`, off by default, egress-limited to the hosts it declares
  (https, public names only), with its key stored like any other. Data only, never code; bad manifests are
  skipped and shown to admins on the Privacy page.

- Helm chart (ADR 0043, `docs/kubernetes.md`): one hardened replica with a kept PVC, master key from an
  existing Secret, optional Ingress and NetworkPolicy, Postgres via a Secret; `helm lint` and kubeconform in CI.

- Read-only MCP server (ADR 0042, `docs/mcp.md`): `POST /api/v1/mcp` (Streamable HTTP, stateless) with a
  read-scoped API token; tools `get_score`, `explain_score`, `list_findings`, `get_weekly_plan`,
  `get_checklist`, `list_accounts`, each served through the existing GET route as the caller, with titles
  rendered in the user's language.

- Household assist sessions (ADR 0041): a household admin asks to help, the member allows it on their
  own device, and for 2 hours the admin works through the member's weekly tasks and open checklist items
  and can tick them for them. Requests lapse after 15 minutes; either side can end it; every change is
  audited with the admin as actor. Never reachable with API or CLI tokens.

- `hirz scan domain <name>` (ADR 0020 amendment): adds the domain if needed, runs the server-side checks
  now and prints a summary or `--json`.

- Personal API tokens (ADR 0040, `docs/api.md`): `hirz_pat_` tokens from Settings, shown once and stored
  as SHA-256, with `read` and/or `write` scope and a 1–365-day expiry. They reach ordinary user routes only:
  never re-auth routes, `/me`, `/auth`, `/cli`, legacy, assist, key material or admin routes. The OpenAPI
  document declares the bearer scheme.

- Digital legacy (ADR 0039): a dead man's switch. After 30–730 days without a browser sign-in (default 90)
  and three critical warnings (14, 7 and 1 day before, at least 20 hours apart), each verified trusted
  contact gets the emergency kit by plain-text email in their language, with the owner's note. Contacts are
  verified by a code they read back to the owner. CLI, agent and API tokens don't count as activity.

- OIDC sign-in (ADR 0038, `docs/oidc.md`): one identity provider (Authelia, Authentik, Keycloak) as an
  extra sign-in method, linked by each person from Settings. Matched by issuer and subject only, never
  by email; never counts as a re-auth.

- Custom profiles (ADR 0037): per-pillar multipliers and per-checklist-item weight and applicability on top
  of the base threat profile.

- Achievements (ADR 0036): 14 badges from the user's own data, earned once and kept; opt-out.

- Programs (ADR 0035): five guided multi-week plans (email in 30 minutes, password manager migration,
  family baseline, journalist/activist, freelancer) built from checklist items, checks and manual steps.

- Username exposure (ADR 0034): own handles checked on 23 sites (list adapted from Sherlock, MIT), opt-in
  provider `username_check`; hits keep site keys only; `id_handle_accounts` finding.

- Data brokers (ADR 0033): California registry (provider `ca_broker_registry`) plus a curated UK/EU list;
  GDPR / UK GDPR / CCPA / other deletion letters generated in the browser; requests tracked with 30/45-day
  follow-ups and a `broker_reply_overdue` finding.

- Connected apps (ADR 0032): guided review with deep links for Google, Microsoft, GitHub, Meta, Apple and X;
  `apps_review_due` every 180 days; one-shot GitHub key check (provider `github_api`), token never stored.

- Self-hosted services (ADR 0031, `docs/services.md`): read-only Docker inspection through a socket proxy
  (`HIRZ_DOCKER_PROXY_URL`, provider `docker_proxy`): exposed admin UIs and databases, socket mounts,
  privileged or host-network containers, old images.

- Devices (ADR 0030, `docs/devices.md`): manual phones, tablets and computers with guided yes/no checks and
  `dev_*` findings, and `hirz-agent posture` check-ins for disk encryption, firewall, screen lock and updates.

- Account domains from browser history (ADR 0029): Takeout / Safari / any URL list, parsed in the browser;
  only the ticked domains are sent.

- Dormant accounts with JustDeleteMe deletion links, and the email compartmentalization score with an
  `id_critical_email_shared` finding (ADR 0028).

- Blast-radius graph (ADR 0027): which accounts can reset which; `crit_blast_hub` for an unprotected hub.

- Printable posture report and emergency kit (ADR 0026), in the browser, no server-side PDF.

- Notifications (ADR 0016 amendments): per-channel routing, quiet hours, weekly digest; Gotify, Discord,
  Slack and Matrix channels; Apprise URLs fill the add-channel form.

- Domains (ADR 0025, `docs/domains.md`): DNS, SPF/DKIM/DMARC, MTA-STS, CAA, DNSSEC and dangling-CNAME
  checks; RDAP, TLS and HTTPS checks with 60/30/7/1-day expiry alerts; lookalike domain monitoring.

- Home network, continued (ADR 0024 amendments): mDNS/SSDP discovery, UPnP IGD facts and OUI vendors;
  Wi-Fi security, WPS, router default-password risk and IoT placement; public address and double NAT;
  router settings; check from outside (manual one-time code or server-side provider `outside_check`).

- Home network and the Hirz agent (ADR 0024, `docs/agent.md`): register private address ranges with an
  explicit scanning consent, enrol a Go agent (stdlib only, no raw sockets or capabilities, static
  distroless image) with a one-time code, and let it scan on server-signed instructions it verifies
  and re-checks. Devices (ARP-cache MACs, reverse DNS, top-100 TCP ports) show on the new Network page
  with trust marking. New-device and agent-offline alerts; findings `net_device_unknown`,
  `net_risky_port`, `net_agent_offline` give the network pillar its first data. CI builds and tests the
  agent (coverage ≥ 70%).

- HIBP domain search (ADR 0023, `docs/hibp-domains.md`): Administration → Domain breaches lists breached
  addresses and stealer-log sites for the operator's verified HIBP domains, checked weekly. Results are
  encrypted with the settings key, admin-only and audited; new pairs alert admins without naming them.

- Infostealer exposure (ADR 0023): HIBP stealer logs for addresses on the operator's verified domains
  (reuses the HIBP key) and Hudson Rock's free lookup for other addresses (terms unverified, flagged on
  the Privacy page). Hits are encrypted, become `infostealer_hit` findings with a clean-up playbook, and
  send a critical notification without naming sites. Providers can now share another provider's key,
  and the Privacy page shows which providers' terms Hirz couldn't verify. Phone exposure is documented
  as deferred: no usable provider offers it.

- Recovery fire drills (ADR 0022): each critical account with recovery codes, a recovery contact or an
  enrolled key gets a guided drill every 3–12 months (default 6). Answers only, no free text. New
  findings `drill_overdue` (14 days past due) and `drill_failed`. Daily `drill-scheduler` job.

- Security key and passkey inventory (ADR 0022): physical keys and passkey providers with an encrypted
  "where it is kept", enrolled per account. Enrolled keys count as 2FA methods. New finding
  `crit_single_key` for a critical account with one key and no other way back in.

- Re-import diffing (ADR 0021): each import records what was fixed and what regressed (breached, weak,
  reused, non-HTTPS) plus new, removed and changed entries, compared with the merged vault before it.
  Shown after saving, in the import history, and in `hirz import`/`sync` output. Counts only.

- Generic CSV import with column mapping (ADR 0021): the worker reads only the header and suggests a
  mapping; an unrecognised CSV opens the mapper. CLI: `hirz import <file> --map url=…,password=…`.

- Importers (ADR 0021): LastPass CSV, Dashlane CSV, NordPass CSV, KeePass 2 XML and Enpass JSON, with
  synthetic fixtures. A restricted XML reader for the worker refuses DOCTYPE and entities.

- `hirz` CLI (ADR 0020, `docs/cli.md`): `login` (one-time enrolment code, device file `0600`), `import
<file>`, `sync bitwarden|keepassxc|1password` (runs `bw` / `keepassxc-cli` / `op` with argument arrays,
  output kept in memory), `score`, `logout`. It analyses locally with the web app's code and sends derived
  facts only. It unlocks with the device key or the analysis passphrase, opens the household key if
  held, and publishes the member's household box key. Includes scheduling docs for a systemd timer and
  cron. No new dependencies.

### Fixed

- The Docker image failed to start since data brokers: `@hirz/importers` was missing at runtime. A packaging
  test now checks the server's workspace imports against `package.json` and the Dockerfile.

- Personal API tokens now work without an `Origin` header when no cookie is sent, so `curl` writes
  succeed (ADR 0002 layer 1, as for CLI device tokens).

- Finding titles, explanations and fixes now receive the finding's details (domain findings rendered empty).

- The Origin check now accepts cookieless CLI requests (device token or enrolment) that carry no
  `Origin` header. Cookie requests and wrong origins are still refused.

- CLI devices (ADR 0020), server and web part: Settings → Command line creates a one-time enrolment
  code that carries a device key generated in the browser. The key wraps the Client Secret (new `device`
  wrap kind) and never reaches the server, so scheduled CLI syncs need no passphrase. Device tokens
  (`Bearer hirz_dev_…`, SHA-256 at rest) work only on routes marked for the CLI (`/cli/me`, imports,
  Pwned Passwords range, score, household box key), can't pass re-auth, and are revoked together with
  their wrap. Imports through a device are recorded as `via: cli`.

- Household mode, part 3 (ADR 0019): shared household accounts (router, ISP, streaming, utilities).
  Household admins add them for any member and can reassign manually entered ones (notes re-encrypted
  for the new owner; identity links dropped). Owners share or unshare their own accounts from the
  account editor. Other members see a read-only list with site, importance, 2FA and owner, never notes or
  identities. Findings and score stay with the owner.

- Household mode, part 2 (ADR 0019): cross-member password reuse without the server seeing passwords.
  Each member's browser derives an X25519 key from their Client Secret; the first unlocked household
  admin creates a Household Reuse Key and seals it to each member (libsodium sealed boxes, in the import
  worker). Imports add a household tag next to the personal one, and a password shared with another
  member becomes a "Password shared in the household" finding, without saying who. The Family page shows
  key status, key fingerprints for in-person verification, a re-import hint, and HRK rotation
  (recommended when a key holder leaves).

- Household (family) mode, part 1 (ADR 0019): the instance admin creates a household; household
  admins invite people by one-time link (optionally emailed), with roles admin / member / dependent.
  Invitees create their own account and passkey (or password + TOTP); signed-in users can join with
  their account. Admins see each member's score, finding counts and task kinds. They see details only
  for dependents (disclosed and acknowledged at join) or members who choose to share, and never
  identifiers, notes or reuse tags; every view is audited. Household score (mean of members) with
  nightly snapshots; last-admin protection; leaving and account deletion clean up membership. New Family
  and Join pages (en + ar).

- Demo mode (ADR 0018): `HIRZ_DEMO_MODE=true` seeds a fictional user (identities, invented
  breaches, derived vault facts, accounts, checklist, findings, ten weeks of history), skips setup,
  offers "Explore the demo" on the login page, rejects every write with `demo_read_only`, keeps
  language/theme on the device, shows a banner, and reseeds nightly via a `demo-reset` job.

- Encrypted backups (ADR 0017): daily age-encrypted SQLite snapshots (passphrase or `age1…`
  recipient) with manifest, SHA-256 and rotation; monthly restore test that checks integrity and the
  running master key; `main.ts backup` / `main.ts restore <file>`; Admin backups list, run and test.
- Self-audit page ("Hirz health"): HTTPS, exposure, master-key backup and location, backups, restore
  test, audit chain, demo mode, providers, updates.
- Settings → Your data: JSON export (re-auth; no secrets), delete all my data, delete my account (not
  the last admin).

- Notifications (ADR 0016): ntfy (JSON publishing, optional token), webhook (optional HMAC-SHA256
  signature), Telegram bot and email (Nodemailer over `HIRZ_SMTP_*`). Per-user channels encrypted with
  the user's key, write-only secrets, minimum severity, minimal-by-default message detail, test send,
  delivery log, retries through the job queue. Alerts for "a service you use was breached" and new
  identity breaches. Channel types are off until an admin enables them; new `email` provider entry.
- Settings → Notifications page (en + ar).

- Security checklist (ADR 0015): 48 items in 11 sections adapted from Lissy93's Personal Security
  Checklist (attributed; CC BY 4.0 / MIT), en + ar, with priorities, weights and profile
  applicability in `data/checklist/checklist.yaml`; seven automatic checks from Hirz's own data;
  "doesn't apply to me"; each open item is a `checklist_item` finding feeding the Checklist pillar.
- Threat profiles (Everyday, Elevated, High-risk) selectable on the Checklist page and in Settings;
  they change applicable items and pillar weights.

- Findings engine (`@hirz/findings`, ADR 0014): 15 finding kinds across passwords (breached, reused,
  weak, insecure URL, stale, changed since the site's breach), 2FA coverage (missing, weak, passkey
  unused), critical accounts (the hardening checklist) and identity exposure (unresolved breaches,
  "a service you use was breached"). Stable account subjects across imports; open / snoozed /
  resolved / ignored lifecycle where "mark as fixed" sticks until newer facts disagree.
- Scoring (`@hirz/scoring`): PLAN §8 pillar formula with tier multipliers, coverage, threat-profile
  weights, per-finding "why this score" and golden tests; all weights in `weights.ts`.
- Weekly plan: ≤ 5 tasks ranked by score gain per minute, ≤ 2 per kind, at least one critical-account
  task, rollover, auto-completion when a re-import fixes the finding; streaks and a year heatmap.
- Daily score snapshots (nightly `score-snapshot` job) and score history.
- Dashboard with score ring, pillars, explanation, this week's tasks, history and heatmap; Findings page
  with what / why / how to fix and mark as fixed, snooze, ignore (en + ar, RTL).

- Account inventory (ADR 0013): accounts built from vault imports (deduped per site + login, linked to
  `vault_entries.account_id`) plus manual entry; importance tiers suggested from
  `data/critical-domains.yml`; 2FA methods, SMS fallback, recovery email/phone/codes, encrypted notes
  and recovery-code location, review stamps. Imported accounts removed with their import unless edited.
- 2FA Directory (v4) and Passkeys Directory (v1) datasets: weekly `datasets-sync` job and admin
  "sync now", off by default, parsed into known fields with https-only links, previous copy kept on a
  broken upstream; site-support hints and attribution on the Accounts page.
- Critical-account hardening checklist (phishing-resistant 2FA, offline recovery codes, verified
  recovery contact, no SMS) with "not available on this site" from the datasets.
- SMS / phone single-point-of-failure report grouped by phone, sole-factor flags, SIM-swap explainer
  and a carrier port-out PIN checklist item per phone.
- Phone identities (encrypted, never monitored or sent to providers).
- Service-breached matcher now uses real account domains; each match becomes a finding. Accounts list catalog breaches for their site.
- Accounts page (en + ar, RTL), Jobs page dataset sync button.

- Egress module (ADR 0009): the only path for outbound HTTP, with a provider registry, per-provider host
  allowlist, https-only, connect-time SSRF checks (private, loopback, link-local, CGNAT, ULA, multicast,
  IPv4-mapped/NAT64/6to4), no redirects, timeouts and size caps. ESLint forbids `fetch`/`http` elsewhere.
- Provider settings: instance-wide, off by default; API keys encrypted under a new HKDF settings key with
  per-provider AAD, write-only over the API, re-auth required to change.
- Zero-knowledge vault import (ADR 0012): Bitwarden (JSON/CSV), 1Password (1PUX/CSV), Chrome/Edge/Brave,
  Firefox, KeePassXC, Apple Passwords and Proton Pass parsed in a Web Worker (`packages/importers`, with
  synthetic fixtures and property tests). `packages/analysis` derives strength (zxcvbn-ts + Arabic
  transliterations), eTLD+1, length/crack buckets, Pwned Passwords counts (k-anonymity via a padded,
  cached server proxy) and keyed reuse/username tags. Only these facts are uploaded.
- Client Secret is now random and wrapped per unlock method (passkey PRF evaluated locally, or an
  Argon2id passphrase). Several passkeys share one secret. The server stores only the wraps.
- Imports merged across managers (latest import per source, deduped by domain + username tag). Passwords
  page with preview of what will be sent, import history and unlock-method management (en + ar).
- CSP `script-src` gains `'wasm-unsafe-eval'` for libsodium's WASM in the import worker.
- Identities & breaches (ADR 0011): monitored email identities (encrypted, per-user blind index), HIBP
  `breachedaccount` (admin key) with XposedOrNot fallback, daily HIBP breach catalog sync (first sync is
  a baseline), breach details with data classes and flags, acknowledge/resolve with history, and
  remediation playbooks from `data/playbooks/*.yaml` (en + ar).
- Service-breached matcher for newly catalogued breaches.
- Table-backed job queue and scheduler for SQLite and Postgres (ADR 0010): dedupe keys, compare-and-set
  claims, exponential backoff, `Retry-After`, dead letters, Admin → Jobs page with retry.
- Settings → Privacy & providers page (en + ar): what each provider receives, toggles for admins, last
  use / last error, onboarding review step with a dashboard reminder. Demo mode disables all egress.

### Fixed

- Docker image build: pnpm settings are passed as `pnpm_config_*` (pnpm 11 ignores `npm_config_*`, so
  the longer fetch timeout and retries never applied); the registry metadata cache used by pnpm's
  supply-chain policy check is now a BuildKit cache mount; `better-sqlite3` uses its bundled prebuilt
  binary instead of an implicit `node-gyp` rebuild that needed Python and a C++ toolchain.

## [0.0.1] — 2026-11-25 — Phase 0: foundation

### Added

- Monorepo (pnpm + Turborepo), strict TypeScript, ESLint/Prettier, Vitest, Playwright, ADRs 0001–0008.
- `@hirz/crypto`: XChaCha20-Poly1305 envelope encryption with storage-bound AAD, HKDF sub-keys,
  DEK wrapping, key-check value, HMAC blind index, Client Secret derivation (PRF / Argon2id), reuse tags.
- `@hirz/db`: SQLite (WAL) + Postgres schemas with parity test, forward-only migrations with
  pre-migration SQLite backup, hash-chained append-only audit log.
- Server (Fastify 5): Zod-validated config, setup wizard API with one-time setup code, passkeys with PRF
  detection, password + mandatory TOTP fallback, hashed rotating sessions, CSRF protection, re-auth,
  progressive backoff, strict security headers, problem+json errors, OpenAPI.
- Web PWA: setup wizard, login, settings, audit log viewer; English + Arabic (RTL), Arabic-Indic
  numerals option, dark/light theme, Trusted Types, self-hosted fonts, offline read-only shell.
- Docker image (distroless, non-root, read-only root FS), compose files (default, Caddy, Postgres),
  CI (lint/typecheck/tests with Postgres, e2e, multi-arch build, SBOM, Trivy, gitleaks, CodeQL), Renovate.
- Tests: authz matrix over every route × role, secret-leak invariants, software WebAuthn authenticator,
  e2e with a virtual authenticator under the production CSP.
