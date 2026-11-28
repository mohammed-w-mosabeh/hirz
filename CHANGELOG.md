# Changelog

All notable changes are documented here. Format: [Keep a Changelog](https://keepachangelog.com/),
versioning: SemVer.

## [Unreleased]

### Added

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
- Service-breached matcher for newly catalogued breaches. It is wired to account inventory in step 1.4.
- Table-backed job queue and scheduler for SQLite and Postgres (ADR 0010): dedupe keys, compare-and-set
  claims, exponential backoff, `Retry-After`, dead letters, Admin → Jobs page with retry.
- Settings → Privacy & providers page (en + ar): what each provider receives, toggles for admins, last
  use / last error, onboarding review step with a dashboard reminder. Demo mode disables all egress.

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
