# 0023 — Infostealer exposure, HIBP domain search, phone exposure

- **Status:** accepted
- **Date:** 2026-11-30

## Context

PLAN §2.2 (P2) lists three items. An **infostealer exposure check** ("e.g. Hudson Rock free OSINT
endpoint — verify terms, rate limits, and data handling; keep behind a provider adapter, opt-in"; a hit
means an active session-theft risk and needs a playbook). **Domain-wide breach monitoring** through
HIBP domain search, which requires domain verification on HIBP. **Phone exposure**, marked [C]: only
where a provider supports it.

PLAN §18.6 asks for each API's terms to be verified. On 2026-11-30 we read these pages:

- **HIBP API v3** (`haveibeenpwned.com/API/v3`) and its **Terms of Use**:
  - Breach data is CC BY 4.0. Results shown to anyone other than yourself need visible attribution and a
    link to haveibeenpwned.com. Pwned Passwords needs no attribution.
  - Authenticated APIs need a `user-agent` header.
  - `breachedDomain/{domain}` returns `{ alias: [breach names] }`. It needs the domain to be verified on
    the key owner's dashboard (else 403). 404 means no breached addresses.
  - `subscribedDomains` lists the key owner's verified domains (`DomainName`, `PwnCount`, …).
  - The stealer log APIs need a Pro subscription:
    - `stealerLogsByEmail/{email}` returns a sorted array of website domains. The address must be on a
      domain that is verified on the dashboard.
    - `stealerLogsByEmailDomain/{domain}` returns `{ alias: [website domains] }`.
    - 404 means no entries. No endpoint returns passwords.
  - The terms forbid searching or monitoring domains on behalf of a third party. Showing your own users'
    results inside your own product is allowed under a paid plan with email search.
  - The API has no phone or username search.
- **Hudson Rock:** `cavalier.hudsonrock.com/docs` answered 403, and the free-tools, terms and privacy
  pages rendered no text for an automated reader. **Its terms could not be verified.** The owner chose to
  integrate it anyway, off by default and clearly marked unverified, as XposedOrNot was in ADR 0011.

## Decision

### Providers

| Provider       | Host                      | Key                                         | Personal | Terms verified |
| -------------- | ------------------------- | ------------------------------------------- | -------- | -------------- |
| `hibp_stealer` | `haveibeenpwned.com`      | the `hibp_account` key (Pro plan)           | yes      | yes            |
| `hibp_domains` | `haveibeenpwned.com`      | the `hibp_account` key (domain search plan) | yes      | yes            |
| `hudson_rock`  | `cavalier.hudsonrock.com` | none                                        | yes      | **no**         |

`ProviderDef` gains:

- `keyFrom`: a provider that reuses another provider's key. It can only be enabled when that key is
  set, and egress reads the key from there. Entering one HIBP key once is enough.
- `termsVerified`: the Privacy page shows "Terms not verified" for providers where it is false
  (`xposedornot`, `hudson_rock`).

Every egress call already sends a fixed Hirz `user-agent` (ADR 0009), which HIBP requires. It names
the product and nothing about the instance.

**HIBP verified domains.** The list from `GET /subscribedDomains` is cached in `meta`. A daily job
refreshes it while `hibp_stealer` or `hibp_domains` is on. Only domain names are stored.

### Infostealer check

The check covers **email identities with `monitor` on**. The identity's existing monitoring consent
covers every enabled breach provider, and the Privacy page lists what each one receives. Each identity
is checked weekly at a stable offset within the day, and also when the user presses "Check now".

Provider choice for an address:

- `hibp_stealer`, if it is on and the address's domain is one of the verified domains.
- Otherwise `hudson_rock`, if it is on.
- Otherwise the check is skipped, and the identity shows "no infostealer provider".

When the address qualifies for HIBP, nothing is sent to Hudson Rock, so the address goes to fewer
parties.

- **HIBP:** `GET /stealerLogsByEmail/{email}`. The site list goes through the domain normaliser, is
  capped at 500 and deduped. One hit row per identity holds the site list.
- **Hudson Rock:** `GET /api/json/v2/osint-tools/search-by-email?email=…`. The response format comes
  from public descriptions of the free tool, not from verified docs, so the parser is defensive:
  - A hit is a non-empty `stealers` array. Anything else that isn't `{ stealers: [] }` is a
    `bad_response`.
  - Per stealer it keeps only `date_compromised`, `operating_system`, `computer_name`, and the corporate
    and user service counts.
  - `top_passwords`, `top_logins`, `ip`, `malware_path` and `antiviruses` are **dropped unread**. They
    are partly masked credentials and device paths that Hirz has no use for.
  - One hit row per stealer, keyed by its compromise date.

**Table `infostealer_hits`:**

- `id`, `user_id`, `identity_id` (cascade), `provider`, `provider_key` (unique with the identity),
  `observed_at` (compromise date, if known).
- `details_enc`: the user's DEK, AAD `infostealer_hits|details_enc|<id>`, holding
  `{ sites?, os?, computerName?, services? }`.
- `status` (`open` | `acknowledged` | `resolved`), `history`, `first_seen`, `last_seen`, `resolved_at`.

A later empty answer doesn't delete hits: stealer logs don't expire. If an existing hit's details
change, for example new sites, it is updated, and reopened if it was resolved.

Identities gain `stealer_checked_at`, `stealer_check_provider` and `stealer_check_error`.

**Finding `infostealer_hit`** (identity pillar, severity 1.0, tier high, subject type
`infostealer_hit`):

- It counts until the user resolves the hit. Resolving the finding resolves the hit, as with
  `breach_unresolved`.
- `factsAt` is the last time the details changed.
- The fix is a fixed playbook:
  1. Clean or reinstall the infected device.
  2. Sign out every session.
  3. From a clean device, change the passwords of the listed sites first.
  4. Revoke tokens and app passwords.
  5. Turn on 2FA.
- Listed sites that are in the user's account inventory are marked on read.

**Notification** event `infostealer_hit`: critical, links to `/identities`. The text never names sites,
devices or the address, even on channels set to "full" detail.

### HIBP domain search (admin)

A verified HIBP domain belongs to the key owner, who is the instance operator. Its results cover every
address on that domain, including people who may not use Hirz. So domain search is **admin-only**: it
uses the `admin` policy and appears on Admin → Domain breaches. The terms' third-party rule means the
operator should only add domains they control. The page says so, and `docs/hibp-domains.md` explains how
to verify a domain on HIBP.

- **Table `hibp_domain_results`:**
  - `domain` (primary key), `checked_at`, `error`.
  - Counts: aliases, breach pairs, stealer pairs.
  - `data_enc`: the instance settings key, AAD `hibp_domain_results|data_enc|<domain>`. It holds
    `{ breaches: { alias: [names] }, stealer?: { alias: [sites] } }`.
- **Checks:** weekly per verified domain, plus "check now". The job calls `breachedDomain`, and also
  `stealerLogsByEmailDomain` when `hibp_stealer` is on.
- **Alerts:** alias→breach or alias→site pairs that are new since the last check notify every admin
  (`domain_breach`, warning). The message has no aliases or domains.
- A domain that drops off `subscribedDomains` has its results deleted.

### Phone exposure

No provider we can use offers a phone search today. HIBP's API has none, and neither does XposedOrNot.
**Deferred**, with nothing built. This ADR and `docs/third-party.md` record that. Phone identities are
still never sent to any provider (ADR 0013).

### Attribution

Every page that shows HIBP breach or stealer data carries "Data from Have I Been Pwned"
(CC BY 4.0) with a link: the Identities page and the Admin domain page.

## Consequences

- An admin who enables `hudson_rock` sends monitored addresses to a provider whose terms Hirz couldn't
  check. The Privacy page shows the warning next to the switch, and the third-party table lists it as
  unverified.
- HIBP stealer coverage only reaches addresses on the operator's verified domains. Gmail-type addresses
  rely on Hudson Rock, or get no coverage.
- Domain search results include addresses of people outside Hirz. They are encrypted at rest, admin-only,
  and every view is written to the audit log.

## Alternatives considered

- **Per-identity opt-in only for infostealer checks.** That means one more consent toggle for a provider
  the Privacy page already discloses. Rejected: identity monitoring already means "check this address
  with the enabled providers".
- **Domain search visible to users whose identity is on that domain.** It would show other people's
  aliases. Rejected.
- **Storing the Hudson Rock masked passwords to show "which password leaked".** That is credential
  material Hirz doesn't need. Rejected.
