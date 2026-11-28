# 0011 — Identities, breach providers, catalog sync and playbooks

- **Status:** accepted
- **Date:** 2026-11-28

## Context

PLAN §2.2 (Phase 1 step 2): monitor email identities through HIBP `breachedaccount` (the admin's API
key) or XposedOrNot (free), show breach details, acknowledge/resolve with history, generate remediation
playbooks from data classes (YAML in `data/playbooks/`), and alert when a service the user has an account
with is breached. Accounts arrive in step 1.4.

## Decision

**Identities.** `identities` stores `value_enc` (user DEK, AAD = table/column/row) and `value_bidx`
(blind index of the normalised value, purpose `identity.email:<user id>`) with
`unique(user_id, value_bidx)` for dedup. The purpose includes the user id, so the same address belonging
to two users can't be linked from the database alone. Household-level matching (Phase 2) will use its
own household-scoped index. Phase 1 accepts `type = email` only. Phone and username come in later phases, but the column
allows them. Normalisation: trim + lowercase. No provider-specific aliasing such as Gmail dots, because
that would change what gets sent.

**Providers.** A `BreachProvider` interface with a fake for tests. Adapters only build URLs and parse
responses (pure functions, tested on synthetic fixtures) and call out only through egress (ADR 0009).

- `hibp_account`: `GET https://haveibeenpwned.com/api/v3/breachedaccount/{email}?truncateResponse=true`
  with the `hibp-api-key` header. 404 = no breaches. 429 → retry at `Retry-After`. 401/403 → the job is
  marked dead with `auth`, and the Privacy page shows the provider's last error. Calls are spaced by the
  provider's `rate_limit.minIntervalMs` (default 6 s, i.e. the lowest paid tier).
- `xposedornot`: `GET https://api.xposedornot.com/v1/check-email/{email}`, no key. A "not found"
  response = no breaches.
- Choice per check: HIBP if it is enabled and has a key, else XposedOrNot if enabled, else the check is
  skipped and the UI says no breach provider is on. Results from both are mapped to the HIBP catalog by
  case-insensitive name. An unmatched name creates a stub catalog row (`provider = xposedornot`, no data
  classes), so we never invent details.
- The email is in the URL path for both APIs. Egress already keeps paths out of logs, errors and stored
  status. Job payloads hold only the identity id. The plaintext email is decrypted inside the job and
  never stored anywhere else.

**Catalog sync.** `hibp_catalog` (`GET https://haveibeenpwned.com/api/v3/breaches`, no key) is upserted
into `breaches` keyed by `(provider, provider_key)`. Descriptions arrive as HTML: tags are stripped
server-side, and the UI renders only text (Trusted Types, ADR 0008). The **first** successful sync is
only a baseline. Later syncs report breaches that are new to the table (`added`), which feeds
service-breached matching.

**Service-breached matching.** A pure `matchServiceBreaches(added, accounts)` matches a breach domain
to account domains (exact, or the account domain is a subdomain of the breach domain). Fabricated and
spam-list breaches are ignored. In this step the hook runs after every sync with an empty account source.
Step 1.4 (account inventory) plugs in the real source and step 1.7 the notifications, without changing
the matcher.

**Breach status.** `identity_breaches.status` is `open | acknowledged | resolved` with a `history` JSON
array of `{status, at}`, which the user can see. Resolved breaches stop counting in the score (PLAN §8).

**Playbooks.** `data/playbooks/*.yaml`, parsed with `yaml` (eemeli, ISC, no dependencies; added with the
owner's approval) and validated with Zod at startup. Each playbook has a key, the HIBP data classes that
trigger it, an effort estimate, a priority, and steps given as i18n keys (`playbooks.<key>.*`, en + ar).
A breach's plan is the triggered playbooks in priority order. A catalog test checks that every
referenced key exists in both languages.

## Consequences

- Terms for HIBP and XposedOrNot were **not verified online in this step** (the owner declined fetching
  docs). `docs/third-party.md` marks them unverified, and the providers stay off by default until verified.
- XposedOrNot hits that HIBP doesn't know have no data classes. They get the generic playbook only.

## Alternatives considered

- Syncing XposedOrNot's own catalog as well: a second source of truth with different names. Deferred.
- Client-only identities (`storage = client_only`): not possible for server-side monitoring. That column
  value is reserved for later.
