# 0028 — Account footprint: dormant accounts, deletion links, email compartmentalization

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.3 (P3):

- "Dormant accounts → 'delete this account' task with deletion link (JustDeleteMe-style dataset,
  verify license)";
- "Email compartmentalization score: accounts per email; recommend aliases … for low-tier accounts
  and a separate, unpublished email for critical ones."

## Decision: dormant accounts and deletion links

**Dataset.** A new provider `justdeleteme` (category `datasets`, off by default, host
`raw.githubusercontent.com`). It downloads `jdm-contrib/jdm/master/_data/sites.json` weekly through
the existing dataset sync (ADR 0013) into `site_datasets` (`dataset = 'deletion'`).

- **Licence:** the repository's LICENSE is MIT ("Copyright (c) 2013-2020 Robb Lewis, The JDM Contrib
  Team, & various contributors"). It doesn't name the data file, so coverage is inferred. For that
  reason the provider is marked **terms not verified**, and Hirz fetches the file at runtime rather than
  bundling it (PLAN §18.6).
- **Parser:** entries need a known `difficulty` (easy / medium / hard / limited / impossible). A link
  is kept only if it is https, and only valid domains (`www.` stripped). The first entry naming a
  domain wins. `email` present means deletion by email.
- **Account API:** `site.deletion = { url, difficulty, byEmail }` (or null), looked up like the 2FA
  data, domain then parents.

**Dormancy is the user's call.** The account status `dormant` already exists, and Hirz doesn't guess
which accounts are unused. An account marked dormant produces `acc_dormant` (identity pillar, 0.2) with
the deletion page as the finding's guide link. Setting the status to `deleted` resolves it. The account
editor shows the difficulty and the link while the account is dormant.

## Decision: email compartmentalization

**Pure computation, no new data.** `compartments(accounts, emails)` counts active accounts per email
identity by tier (from the sign-in identity recorded on each account). Exposed as
`GET /api/v1/identities/compartments`:

- `score` — % of critical accounts (with a recorded sign-in email) whose address no _normal_-tier
  account uses; `null` when there are none. High-tier accounts don't count against isolation: they're
  often legitimately on the main address.
- `sharedWithCritical` — addresses used by ≥ 1 critical and ≥ 3 normal accounts (`SHARED_THRESHOLD`).
- `aliasCandidates` — addresses with ≥ 10 normal accounts (`ALIAS_THRESHOLD`): suggest aliases
  (SimpleLogin, addy.io, Firefox Relay, Apple Hide My Email). Advice only, no finding.

**Finding.** Each `sharedWithCritical` address produces `id_critical_email_shared` (identity pillar,
0.4, 45 min, tier critical) on a new subject type `identity`. The details carry the identity's own label
and the count only; the address itself stays encrypted and is never copied into a finding. An unlabelled
identity displays as "An email address".

**Not done.** Hirz doesn't know whether an address is "published"; that stays in the advice text. No
alias-provider integration (P3 at most; it would need provider API keys).

## Consequences

- One more finding kind and subject type; scoring weights unchanged otherwise.
- The Accounts page shows a compartments card next to the blast-radius card.
