# Hirz threat model (STRIDE) — v0 (Phase 0)

Living document; extended every phase as features add assets and boundaries.

## Assets

| Asset                                                               | Where                                 | Protection                                                                             |
| ------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------- |
| Master key                                                          | `/data/master.key` or operator secret | Never in DB/logs/API (except one-time setup display); key-check value detects mismatch |
| Per-user DEKs                                                       | `users.dek_wrapped`                   | Wrapped under HKDF(master, "hirz-kek-v1"), AAD-bound to user id                        |
| Encrypted columns (TOTP secret; later identifiers, notes, API keys) | DB                                    | XChaCha20-Poly1305, AAD = table/column/row                                             |
| Login password hash                                                 | `password_credentials`                | Argon2id 64 MiB/t=3                                                                    |
| Session IDs                                                         | cookie                                | Only SHA-256 stored; HttpOnly, SameSite=Lax, Secure on HTTPS                           |
| Passkey public keys                                                 | DB                                    | Public data; counters tracked                                                          |
| Client Secret                                                       | browser worker / CLI only             | Random; server stores only wraps it cannot open (ADR 0012)                             |
| Audit log                                                           | DB                                    | Hash chain + DB triggers rejecting UPDATE/DELETE                                       |

## Trust boundaries

1. Browser ↔ server (HTTPS via reverse proxy, or localhost).
2. Server ↔ database file / Postgres.
3. Server ↔ external providers (single egress module, per-provider host allowlist, off by default; ADR 0009).
4. Server ↔ agent / CLI (Phase 2).
5. Household admin ↔ member data (Phase 2).

## STRIDE

| Threat                     | Example                                        | Mitigation (status)                                                                                                                                                                                                                        |
| -------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **S**poofing               | Credential stuffing on password login          | TOTP mandatory with password; progressive backoff; rate limits (P0)                                                                                                                                                                        |
|                            | Phishing of sign-in                            | Passkeys (origin-bound) default (P0)                                                                                                                                                                                                       |
|                            | Hijack of a fresh, exposed instance            | One-time setup code from server logs (ADR 0007, P0)                                                                                                                                                                                        |
| **T**ampering              | Edit audit log in stolen/modified DB           | Hash chain verification surfaced in UI; triggers (P0)                                                                                                                                                                                      |
|                            | Ciphertext row swap                            | AAD binds ciphertext to table/column/row (P0)                                                                                                                                                                                              |
|                            | CSRF                                           | Origin check + synchronizer token + JSON-only (ADR 0002, P0)                                                                                                                                                                               |
|                            | Visitors deface or plant data on public demo   | Every non-GET refused at the edge except demo login/logout (allowlist, fails closed); nightly reseed (ADR 0018, P1)                                                                                                                        |
| **R**epudiation            | "I didn't change that"                         | Append-only audit for setup, auth, credential changes (P0)                                                                                                                                                                                 |
| **I**nformation disclosure | **Stolen DB file**                             | Without the master key: sensitive columns, TOTP secrets unreadable; password hashes Argon2id; sessions hashed (P0)                                                                                                                         |
|                            | Secrets in logs                                | Pino redaction + leak tests over logs and DB rows (P0)                                                                                                                                                                                     |
|                            | XSS → data theft                               | Strict CSP, Trusted Types, no HTML sinks, no third-party scripts (P0)                                                                                                                                                                      |
|                            | Server learns vault passwords                  | Client-side parsing, derived facts only, payload-leak tests (P1)                                                                                                                                                                           |
|                            | SSRF to LAN / cloud metadata                   | One egress module; IP checked at connect time (no DNS rebinding); no redirects; SSRF tests (P1)                                                                                                                                            |
|                            | Provider API key / bot token leaks             | Encrypted (settings key, AAD per provider), write-only API; errors/logs name host only (P1)                                                                                                                                                |
|                            | Data sent without consent                      | Every provider off by default; Privacy page shows what each receives; demo mode blocks all (P1)                                                                                                                                            |
|                            | Monitored emails leak from DB/logs/jobs        | Encrypted with user DEK, per-user blind index; jobs carry ids only; leak test over DB+logs (P1)                                                                                                                                            |
|                            | Cross-user access to identities/breaches       | Every query scoped to the session user; non-owner gets not_found; isolation test (P1)                                                                                                                                                      |
|                            | Hostile provider response                      | Zod-validated, size-capped; HTML stripped server-side, UI renders text only (P1)                                                                                                                                                           |
|                            | Server or DB thief learns vault passwords      | Parsing + analysis in a browser worker; strict payload schema (96-bit tags, enums); e2e request capture + DB/log leak tests (P1)                                                                                                           |
|                            | Offline guessing of reuse tags from DB         | Tags keyed by a random Client Secret the server never holds; only AES-GCM wraps under passkey PRF / Argon2id passphrase (P1)                                                                                                               |
|                            | PRF output leaking to the server               | PRF evaluated with a local-only WebAuthn call; never part of a server ceremony (ADR 0012, P1)                                                                                                                                              |
|                            | Malicious dataset update (2FA/passkeys)        | Known fields only; links kept only as https URLs ≤ 500 chars; entry cap; previous copy kept on empty/broken data; fuzz tests (P1)                                                                                                          |
|                            | Phone numbers, notes, recovery-code location   | Phones encrypted (DEK) and never sent to providers; notes + code location encrypted together with AAD per account row (P1)                                                                                                                 |
|                            | Where security keys are kept                   | Key location encrypted (DEK, AAD per key row); labels/models plain by design; keys and enrollments scoped to the owner, reassigned shared accounts drop them (ADR 0022, P2)                                                                |
|                            | Infostealer data (sites, device names) leaks   | Details encrypted with the user DEK (AAD per hit); masked passwords, logins, IPs and malware paths from providers are dropped unread; notifications never name sites or devices (ADR 0023, P2)                                             |
|                            | Address sent to a provider with unknown terms  | Hudson Rock off by default and flagged "terms not verified"; addresses on verified HIBP domains never go to it (ADR 0023, P2)                                                                                                              |
|                            | Hirz used to scan networks it shouldn't        | Private ranges only (≤ 4,096 addresses), explicit consent recorded per network, CIDR edits clear consent; the server drops reported IPs outside the network; the agent re-checks every range and refuses to dial outside it (ADR 0024, P2) |
|                            | Tampered or replayed agent instructions        | Config signed with an Ed25519 key derived from the master key, pinned at enrolment, 24 h expiry, bound to the agent id; verified in Go against a server-signed fixture (ADR 0024, P2)                                                      |
|                            | Stolen agent token                             | Hashed at rest, valid only on agent routes (refused everywhere else), scoped to one network; revocable on the Network page (ADR 0024, P2)                                                                                                  |
|                            | LAN inventory (MACs, hostnames) leaks          | Encrypted with the settings key (AAD per row), blind-indexed per network; alerts name only the network (ADR 0024, P2)                                                                                                                      |
|                            | Alerts reveal which services a user has        | Channels default to minimal text (no site or breach names); full detail is opt-in per channel; never emails or secrets (ADR 0016, P1)                                                                                                      |
|                            | Notification tokens / webhook secrets leak     | Encrypted with the user DEK; write-only API; egress errors name host only; leak tests over DB, logs and API (P1)                                                                                                                           |
|                            | Off-site backup copy stolen                    | age-encrypted (passphrase/scrypt or X25519 recipient); master key never inside the backup (ADR 0017, P1)                                                                                                                                   |
|                            | Export file leaks personal data                | Re-auth required, rate limited, audited, no-store; never credentials, wraps or notification secrets (P1)                                                                                                                                   |
|                            | Demo mode turned on over real data             | Seed is fictional only; boot wipes users (documented in README/ADR); self-audit flags demo mode (ADR 0018, P1)                                                                                                                             |
| **D**enial of service      | Auth endpoint flooding                         | Rate limiting, Argon2 cost bounded for Pi 4 (P0)                                                                                                                                                                                           |
| **E**levation of privilege | Non-admin reaches admin routes                 | Policy per route, enforced before validation, authz matrix test (P0)                                                                                                                                                                       |
|                            | Malicious household admin reads member secrets | Summaries only (score, counts, task kinds); details only for dependents (disclosed at join) or members who opt in; never identifiers, notes or reuse tags; every view audited (ADR 0019, P2)                                               |
|                            | Household member reaches another member's data | Membership + household role checked in every handler; household-role authz matrix test (ADR 0019, P2)                                                                                                                                      |
|                            | Server learns household passwords via tags     | Household tags are HMACs under an HRK only members' clients hold (X25519 sealed boxes); the server stores public keys and sealed boxes only (ADR 0019, P2)                                                                                 |
|                            | Leaked invite link                             | 32-byte token, SHA-256 stored, single use, 7-day expiry, revocable, rate-limited; re-auth to create (ADR 0019, P2)                                                                                                                         |

## Abuse cases to revisit

- HRK key substitution by a malicious server (it could swap a member's public key and receive the HRK): mitigated
  only by optional in-person fingerprint comparison on the Family page (ADR 0019). A removed member still knows
  the old HRK until an admin rotates it (the UI recommends rotation).
- Compromised agent (P2), malicious dataset update (P1, mitigated in ADR 0013),
  LAN notification targets (refused today; possible admin CIDR allowlist), SSRF via user-supplied domains (P2), legacy contact abuse (P3).

## Known limitations (P0)

- Backoff state is in-memory (resets on restart).
- Master key at rest next to the DB when auto-generated; operators are told to back it up and may
  supply it via secret file instead.
- Postgres deployments must handle their own backups.
