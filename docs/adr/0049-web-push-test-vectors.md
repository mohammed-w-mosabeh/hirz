# 0049 — Web Push crypto: keep node:crypto, pin it to the RFC test vectors

- **Status:** accepted
- **Date:** 2026-12-05

## Context

ADR 0048 implemented Web Push payload encryption (RFC 8291 over RFC 8188 `aes128gcm`) and VAPID
(RFC 8292) with node:crypto and no library. The only test decrypted with a hand-written receiver that
mirrored the implementation, so a mistake made in both (a wrong HKDF info string, a missing octet in the
header) would pass. Before the repository goes public the choice was: prove the implementation against
the published vectors, or replace it with the `web-push` npm package.

## Decision

**Keep the implementation; pin it to the RFC vectors.**

- `aes128gcm()` (the RFC 8188 record step) is split out of `encryptPayload()` so each RFC can be
  checked on its own.
- `apps/server/test/webpush-vectors.test.ts` reproduces, byte for byte:
  - RFC 8188 §3.1 ("I am the walrus", empty keyid, rs 4096);
  - RFC 8291 §5 / Appendix A (the "watermelon" message), with the RFC's fixed sender key and salt,
    including the 86-octet header.
- Both pass. The RFC prose gives lengths one octet too long (54 and `Content-Length: 145`); the encoded
  examples themselves decode to 53 and 144 octets, which is what the tests assert.
- VAPID has no deterministic vector (ECDSA signatures are randomised). It stays covered by verifying the
  ES256 JWT with an independent verifier (node:crypto `verify`, raw P-1363 signature) and checking the
  `aud`/`exp`/`sub` claims and the `k=` key (ADR 0048 tests).

## Consequences

- No new runtime dependency; `web-push` (and its transitive tree) stays out of the server image.
- A regression in key derivation, padding or header framing now fails a test against an external
  reference, not against our own reading of the RFC.
