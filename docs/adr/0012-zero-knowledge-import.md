# 0012 — Zero-knowledge vault import

- **Status:** accepted (partly supersedes ADR 0004)
- **Date:** 2026-11-28

## Context

PLAN §5.1 / §2.1 (Phase 1 step 3): vault exports are parsed in the browser (Web Worker), and only
derived facts reach the server. The facts are domain, username blind index, strength, crack/length
buckets, pwned count, reuse group, insecure-URL flag, TOTP/passkey flags and modified date. Reuse tags
use a key derived from the Client Secret (CS), which the server never sees.

ADR 0004 made the CS the WebAuthn PRF output. PRF output is **per credential**, so a user with two
passkeys would get two different CSs. Their reuse tags and username indexes would then disagree
between imports, which breaks dedupe and reuse detection.

## Decision

**Client Secret = 32 random bytes, generated in the browser on first import**, then stored on the server
only **wrapped**, once per unlock method (`client_secret_wraps`):

- `prf`: wrapping key = `HKDF(PRF output, info="hirz-cs-wrap-v1")`. The PRF eval input stays
  `SHA-256("hirz-cs-v1")` (ADR 0004). One wrap per PRF-capable passkey.
- `passphrase`: wrapping key = `Argon2id(passphrase, salt, m=64 MiB, t=3, p=1)` (ADR 0004 parameters). The
  salt is stored with the wrap.
- Wrap = AES-256-GCM (WebCrypto), 12-byte random IV, AAD = `hirz-cs-v1|<user id>|<wrap kind>`. A wrong
  passphrase or passkey fails authentication, which gives clear feedback without a separate check value.
- Adding or removing an unlock method requires re-auth. The client must unwrap an existing wrap first
  and re-wrap the same CS. Removing the last wrap is a **reset**: all imports are deleted, because their
  tags can't be recomputed.
- **PRF is evaluated by a local-only `navigator.credentials.get`** (random local challenge, user
  verification required). Nothing is sent to the server. The PRF output never leaves the browser, even
  inside `clientExtensionResults`.

Derived keys (WebCrypto HKDF, no libsodium): reuse key `HKDF(CS,"hirz-reuse-v1")` (ADR 0004), username
key `HKDF(CS,"hirz-username-v1")`. Username index = `HMAC(username key, lowercase(trim(username)))`
truncated to 96 bits. Reuse tag = `HMAC(reuse key, password)` truncated to 96 bits.

**Packages.**

- `packages/importers`: pure parsers (browser + Node), one per format: Bitwarden JSON/CSV, 1Password
  1PUX/CSV, Chrome/Edge/Brave CSV, Firefox CSV, KeePassXC CSV, Apple Passwords CSV, Proton Pass
  JSON/CSV. Format detection, plus our own RFC 4180 CSV parser. 1PUX is a zip, read with the
  platform's `DecompressionStream('deflate-raw')` and a minimal zip reader, so no zip dependency.
  Output is `VaultItem[]`, plain values in memory only.
- `packages/analysis`: `VaultItem` → `DerivedEntry` (strength via `@zxcvbn-ts/core` + common/en
  dictionaries + a small Arabic-transliteration list, eTLD+1 via `tldts`, k-anonymity Pwned Passwords
  lookup through an injected range function, HMACs above). Passwords are dropped as soon as each
  entry is processed.
- Pwned Passwords: the client sends the 5-char SHA-1 prefix to `GET /api/v1/pwned/range/:prefix`
  (`^[0-9A-F]{5}$`). The server forwards it through egress (provider `pwned_passwords`,
  `Add-Padding: true`), caches it for 24 h in memory, and returns the body. Suffix matching happens in the
  worker. If the provider is off, `pwned_count` is null ("not checked").

**Server.** `vault_imports` and `vault_entries` as in PLAN §9. `POST /api/v1/imports` takes a strict
Zod schema (unknown fields rejected, sizes and formats bounded: blind indexes must be base64url of 16
bytes, so free text can't slip through). Dedupe across imports: the merged view keeps the latest entry
per `(domain, username_bidx)` from the latest import of each source. `account_id` is filled in by step
1.4.

**CSP.** `script-src` gains `'wasm-unsafe-eval'` so libsodium's WASM Argon2id can run in the worker
(passphrase mode). It allows compiling WebAssembly only, not JavaScript `eval`.

**Dependencies** (approved by the owner): `@zxcvbn-ts/core`, `@zxcvbn-ts/language-common`,
`@zxcvbn-ts/language-en` (MIT); `tldts` (MIT, bundles the PSL under MPL-2.0); `fast-check` (MIT,
dev only); libsodium in the worker chunk only.

## Consequences

- The CS never exists on the server, not even wrapped by a key the server could derive.
- Losing every unlock method means losing the reuse and username correlation. Re-importing after a
  reset rebuilds it.
- Supersedes ADR 0004's "PRF output is the CS". The PRF input and Argon2id parameters stay.

## Alternatives considered

- CS = PRF output (ADR 0004): breaks with more than one passkey.
- Server-side parsing: violates PLAN §5.1.
- `fflate` for 1PUX: unnecessary given `DecompressionStream`.
