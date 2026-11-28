# 0009 — One egress module for all outbound HTTP

- **Status:** accepted
- **Date:** 2026-11-28

## Context

PLAN §5.3: outbound HTTP only through one egress module with a provider allowlist, timeouts and SSRF
protection (block private/link-local ranges for any user-supplied hostname). PLAN §5.4: every external
provider is listed on a Privacy page with what is sent and a toggle; nothing external is called before it
is enabled. PLAN §18.4: API keys and tokens are never logged or persisted in plaintext.

## Decision

- `apps/server/src/egress/` owns every outbound request. Nothing else in the server may call `fetch`,
  `http.request` or `https.request` (enforced by an ESLint `no-restricted-globals`/`no-restricted-imports`
  rule outside that folder).
- **Provider registry** (`providers.ts`): a static list. Each entry has an id, category, the exact hosts it
  may reach (or `userHost: true` for notification targets the user types in), whether an API key is
  required, and i18n keys describing what is sent. The Privacy page renders this list, so the disclosure
  and the enforcement come from the same data.
- **Provider settings** live in `provider_settings` (instance-wide, admin-managed). All providers default
  to **disabled**. API keys are encrypted with an instance settings key (HKDF of the master key,
  `hirz-settings-v1`) with AAD bound to the provider id. Clients only ever see `hasKey`.
- **Request policy** (checked in order): egress not globally disabled (demo mode) → provider known and
  enabled → `https:` only (user hosts may use `http:`) → host on the provider's allowlist (unless
  `userHost`) → no credentials in the URL. Every resolved address is checked at **connect time** in a
  custom DNS `lookup` passed to `node:https`/`node:http`, so DNS rebinding can't swap in a private address
  after validation. Blocked: loopback, RFC 1918, CGNAT, link-local, ULA, multicast, documentation,
  benchmarking, unspecified/reserved, and IPv4-mapped/NAT64 forms of these. IP literals get the same check.
- Redirects are not followed (a 3xx is an error). Hard timeout (default 10 s) and a response size cap
  (default 2 MiB). Fixed `User-Agent: Hirz/<version>` and no other identifying headers.
- Errors are typed (`EgressError` with a code). Logs and errors name only the provider id and host,
  **never the path, query or headers** (Telegram puts its bot token in the path; HIBP sends the key in a
  header).
- Per-provider `last_used_at` / `last_error` are stored so the Privacy page can show when a provider was
  last called.
- **Testing:** the transport is injectable. Policy logic and provider adapters are tested with a fake
  transport (the MSW role in PLAN §18.5, without adding MSW). The real Node transport is tested against a
  local HTTP server, which it must refuse (loopback), with an explicit test-only address override for the
  success path.
- No new dependencies: `node:net` `BlockList` covers address ranges.

## Consequences

- Self-hosted ntfy/webhook targets on a LAN address are refused. If users need that, a later ADR adds an
  admin-set `HIRZ_EGRESS_ALLOW_CIDRS` allowlist.
- Adding a provider means adding a registry entry and en+ar strings for it, which keeps the Privacy page
  complete by construction.

## Alternatives considered

- `undici` with a custom dispatcher: more capable, but it's an extra dependency and has version coupling
  with Node's bundled copy. Not needed for small JSON calls.
- Validating DNS before the request: open to DNS rebinding (TOCTOU). Rejected.
- MSW: fine, but a fake transport gives the same isolation with less machinery.
