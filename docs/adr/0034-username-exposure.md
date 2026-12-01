# 0034 — Username exposure for the user's own handles

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.3 (P3): "Username exposure for **your own** handles across popular sites (Sherlock/Maigret-style
site list), framed as 'accounts you may have forgotten to close'. Only for identities owned by the
requesting Hirz user; rate-limited." Probing sites sends the handle to them, and the egress module only
reaches hosts a provider declares in advance (ADR 0009).

## Decision

**Username identities.** `POST /api/v1/identities` now accepts `type: username` (a leading `@` is
stripped; `[A-Za-z0-9._-]{1,39}`; stored lowercased and encrypted like other identities). They're never
monitored or sent to breach providers.

**A fixed, bundled site list.** `USERNAME_SITES` (shared) is a 23-site subset adapted from the Sherlock
Project's MIT-licensed site data (notice kept in the file and in docs/third-party.md). Each site was
probed from a server on 2026-12-01 with a handle that exists and one that doesn't, and kept only if the
answers differed cleanly. URLs were made canonical because Hirz doesn't follow redirects; four sites
redirect only existing profiles, so for them a redirect means "found". Sites that block servers (403 /
429), always answer the same, or put the handle in the hostname were left out. Per-site handle rules
(e.g. GitHub's) skip sites where the handle can't exist instead of probing them.

**Provider `username_check`** (category accounts, off by default, marked personal): its host allowlist is
derived from the site list, so the Privacy page shows exactly which sites can receive a handle.

**Check.** `POST /api/v1/identities/:id/handles/check` (own `username` identity only, once a day per
handle, 5/min per user) queues a job that decrypts the handle on the server, probes the sites four at a
time (8 s timeout, 2 MB cap) and classifies each answer as found, missing or unknown. Anything unexpected
(blocked, timeout, odd status) is unknown and only counted.

**Results** (`handle_hits`: identity, site key, status, first and last seen; `handle_checks`: last run and
the unknown count). The handle itself is never stored in these tables or in a URL; the page builds profile
links from the identity it already shows. A site later answering "missing" drops a `found` hit; the user's
own answers stay. The user marks each hit **mine: add to accounts** (creates the account with this
identity) or **not mine**. Rows cascade with the identity.

**Finding.** Per handle, sites found that aren't answered and whose domain isn't already in the inventory
raise one `id_handle_accounts` (identity pillar, 0.1): accounts you may have forgotten.

## Consequences

- Site behaviour changes; the list needs re-checking now and then (re-run the two-handle probe).
- A check tells each listed site that someone looked the handle up; that's why it's opt-in per provider,
  per handle and on request only.

## Alternatives considered

- **Fetching Sherlock's full list at runtime:** hundreds of hosts unknown at build time would defeat the
  egress allowlist and the Privacy page's disclosure.
- **Checking from the browser:** CSP forbids cross-origin requests and most sites block CORS anyway.
