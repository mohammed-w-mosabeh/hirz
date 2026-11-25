# Changelog

All notable changes are documented here. Format: [Keep a Changelog](https://keepachangelog.com/),
versioning: SemVer.

## [Unreleased]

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
