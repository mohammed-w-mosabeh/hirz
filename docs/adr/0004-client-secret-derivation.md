# 0004 — Client Secret derivation

- **Status:** accepted, partly superseded by [ADR 0012](0012-zero-knowledge-import.md) (the CS is now a random
  secret wrapped per unlock method; the PRF input and Argon2id parameters below still apply)
- **Date:** 2026-11-25

## Decision

- PRF mode: WebAuthn PRF extension evaluated with `first = SHA-256("hirz-cs-v1")`; the 32-byte output
  is the Client Secret (CS). Whether a credential supports PRF is recorded at registration
  (`webauthn_credentials.prf_supported`).
- Passphrase mode: `CS = Argon2id(passphrase, cs_salt, m=64 MiB, t=3, p=1, len=32)`; `cs_salt` (16 B)
  is stored server-side in `users.cs_salt`.
- Personal Reuse Key = `HKDF-SHA256(CS, salt=empty, info="hirz-reuse-v1", 32)`.
- Implemented once in `packages/crypto` (libsodium-wrappers-sumo + WebCrypto-compatible HKDF), used by
  the browser worker and, later, the CLI.

P0 implements derivation and PRF detection only. CS is first used at vault import (Phase 1). The
server never receives CS or anything derived from it except HMAC outputs defined in PLAN §5.1.
