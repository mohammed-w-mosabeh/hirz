# Why trust Hirz with my vault?

You're being asked to feed a password-manager export into a web app. You should be suspicious. This page
explains what Hirz does with it, how you can check that yourself, and where its limits are. Every claim
links to the code or decision record behind it.

## The short version

- **Your passwords never leave your browser.** The export is opened and analysed inside a Web Worker in
  your browser tab. The server receives _derived facts_ only: a strength score, a breach count, the site's
  domain, and keyed hashes that let it spot reuse without being able to reverse them.
- **The keys for those hashes are yours.** They come from a Client Secret generated in your browser and
  unlocked by your passkey (WebAuthn PRF) or a passphrase. The server stores that secret only in wrapped
  form and can't unwrap it.
- **It's your server.** Hirz is self-hosted, makes no outbound calls until an admin enables a provider,
  and has no telemetry, analytics or "phone home".
- **It's checkable.** AGPL-3.0 source, a test suite that asserts these properties, signed release images
  with an SBOM, and a threat model that lists what it does _not_ protect against.

## What happens during an import

1. You choose an export file (Bitwarden, 1Password, KeePassXC, Chrome, Firefox, Apple, Proton Pass,
   generic CSV, and more). It's read by a parser in a **Web Worker** (`packages/importers`). The file is
   never uploaded.
2. For each entry the worker computes ([ADR 0012](adr/0012-zero-knowledge-import.md), `packages/analysis`):
   - **strength**, with zxcvbn, in the worker;
   - **breach count**, through Pwned Passwords k-anonymity. Only the first 5 hex characters of the
     password's SHA-1 go to the server, which forwards them with padding to HIBP. The match happens in
     your browser;
   - **reuse tag** = `HMAC(reuse key, password)`, truncated to 96 bits, and **username index** =
     `HMAC(username key, username)`. Both keys are derived from your Client Secret
     ([ADR 0004](adr/0004-client-secret-derivation.md)), which the server never has, so it can see that
     two entries share a password without learning anything about it;
   - the site's **registrable domain** (eTLD+1).
3. The plaintext password is dropped as soon as its entry is processed. The upload
   (`POST /api/v1/imports`) uses a strict schema: unknown fields are rejected and every value has a
   bounded format. A hash field can't carry free text, so a bug can't quietly add a password to it.

The worker, key handling and payload builder are covered by unit tests, including tests that the import
payload contains no secret material. CI enforces coverage thresholds for this code
([ADR 0054](adr/0054-coverage-targets.md)).

## What the server stores, and how

- Personal data (email addresses, notes, identities, provider API keys) is encrypted per user with
  XChaCha20-Poly1305 under data keys wrapped by a key-encryption key derived from the instance **master
  key** ([ADR 0003](adr/0003-master-key-bootstrap.md)).
- **Be clear about what that protects.** The server holds the master key: in `/data/master.key` by
  default, or in a file or secret you supply. At-rest encryption protects a stolen database file or
  backup. It does _not_ protect against someone who controls the running server. Your vault passwords
  are safe even then, because they were never there. Your breach results and inventory are not.
- Backups are encrypted with [age](https://age-encryption.org) and don't contain the master key.

## In the browser

- Strict Content-Security-Policy with **Trusted Types**: no inline scripts, no third-party scripts,
  fonts or images, and `frame-ancestors 'none'` ([ADR 0008](adr/0008-ui-components-under-strict-csp.md)).
- The web app loads nothing from any other origin.
- The **browser extension** only reads the page you ask it to check, and tests prove it sends nothing
  about your browsing ([ADR 0051](adr/0051-extension-no-leak-proof.md), [extension.md](extension.md)).

## Outbound traffic

- Every external call goes through a single egress module, and only to the hosts a provider declares.
  It refuses private and loopback addresses, DNS rebinding, redirects to undeclared hosts and oversized
  responses ([ADR 0009](adr/0009-egress-module.md), [ADR 0050](adr/0050-plugin-egress-hardening.md)).
- All providers are **off by default**. The Privacy page shows what each sends and to whom
  ([providers.md](providers.md)).

## Accountability

- Every sign-in, security change, export and admin action goes into a **hash-chained, append-only audit
  log**. Tampering breaks the chain, and **Admin → Self-audit** verifies it.
- Sensitive actions need recent re-authentication. API tokens are scoped, and a read-only token can't
  reach a write endpoint. An MSP admin sees a client's overview only after the client opts in. Both are
  enforced by tests that walk every route ([ADR 0052](adr/0052-token-scope-and-msp-isolation-tests.md)).

## Supply chain

- Release images are built by GitHub Actions from a tagged commit, **signed keyless with cosign**, and
  carry an SPDX SBOM and a GitHub build-provenance attestation. Verification commands are in
  [SECURITY.md](../SECURITY.md#verifying-release-images).
- Runtime images are distroless and run as non-root, with a read-only filesystem and no capabilities.
  CI blocks on Trivy HIGH/CRITICAL findings and runs CodeQL and gitleaks.
- Workflow actions are pinned to commit SHAs. Dependencies are few, licence-checked
  ([third-party.md](third-party.md)), and new releases must age before they can be installed.

## Known limits

We'd rather you read these here than discover them:

- **A compromised server** can serve you modified JavaScript. Then all bets are off, as for any web app,
  including web-based password managers. Hirz narrows this (CSP, signed images, self-hosting), but can't
  remove it. The CLI (`hirz sync`) runs the same analysis locally, without the web page.
- **Household members** share a household reuse key in order to find cross-member reuse. A malicious
  member could use it to test guesses against another member's passwords. This is recorded as a known
  limitation ([ADR 0053](adr/0053-pre-launch-review-fixes.md), [threat-model.md](threat-model.md)).
- **Breach email search** sends your full address to the provider you enable (HIBP or XposedOrNot). That
  is the nature of the lookup.
- Hirz is pre-1.0 and has had one independent review, not a professional audit.

## Verify it yourself

- Open the browser's developer tools → Network while you import. You'll see the `range/XXXXX` prefix
  requests and the final `imports` POST. Inspect its body.
- Read `packages/importers`, `packages/analysis` and `apps/web/src/features/passwords/import.worker.ts`.
  The tests next to them (`import.worker.test.ts`) assert _no network, no plaintext_ in the payload.
- Run the tests: `pnpm test`.
- Found a gap? Please report it privately ([SECURITY.md](../SECURITY.md)).
