# 0050 — Provider plugin egress: adversarial tests, no policy change

- **Status:** accepted
- **Date:** 2026-12-05

## Context

Provider plugins (ADR 0044) let an admin point Hirz at a host named in a JSON manifest. Before the
repository goes public, the question was whether a manifest, or the DNS and HTTP behind a declared
host, can make the server reach somewhere it shouldn't: DNS rebinding, redirects off the declared hosts,
IPv6 and IPv4-mapped answers, and responses large enough to hurt. Existing tests covered each egress
rule in isolation with a built-in provider; nothing ran a plugin through the real transport.

## Decision

**Keep the policy; add end-to-end tests that try to break it** (`apps/server/test/plugin-egress.test.ts`).
Each test runs manifest → `PluginBreachProvider` → `Egress` → the real `nodeTransport`, with an
attacker-controlled resolver and a local server standing in for the plugin host.

- **DNS rebinding:** private answers for a declared host are refused at connect time; a host that
  answers public then private is re-resolved per request and the second request is refused; a mixed
  answer (one private record) refuses the whole host.
- **IPv6 / IPv4-mapped:** loopback, mapped (dotted and hex), IPv4-compatible, NAT64 (well-known and
  local-use), 6to4, Teredo, link-local with zone, ULA, site-local, multicast, documentation; and a
  dual-stack answer with a private AAAA.
- **Redirects:** 301/302/303/307/308 are never followed, including to another declared host or the same
  host. Each surfaces as error `redirect`, never as "no breaches".
- **Size:** reading stops past 1 MiB with or without `Content-Length`; a truncated body is
  `bad_response`; a well-formed 3,000-name list is cut to 1,000.
- **Manifests:** hosts in decimal, hex, short or mapped IP form, `localhost` and local suffixes,
  reverse-DNS names, trailing dots, upper case, homoglyphs and malformed labels are refused at load, and
  so are request URLs whose parsed host differs from the declared one (userinfo, fragment and suffix
  tricks).
- A hostile email (`/../`, `?`, `#`, `@`) stays inside its path segment or query value.

All passed against the existing code, so nothing in the egress or plugin modules changed.

## Consequences

- A future change that follows redirects, caches DNS across requests or widens the host pattern fails
  these tests.
- `redirect` and `blocked_address` stay retryable job errors (a DNS answer can change back); repeated
  failures show on the Privacy page as the provider's last error.
