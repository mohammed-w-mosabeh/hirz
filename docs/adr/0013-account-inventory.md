# 0013 — Account inventory, 2FA/passkey datasets and SMS SPOF report

- **Status:** accepted
- **Date:** 2026-11-29

## Context

PLAN §2.3 / Phase 1 step 4: a unified account inventory built from vault imports plus manual entry,
importance tiers auto-suggested from `data/critical-domains.yml`, the 2FA Directory and Passkeys
Directory datasets, a hardening checklist for critical accounts and an SMS / phone single-point-of-
failure (SPOF) report. ADR 0012 left `vault_entries.account_id` for this step, and ADR 0011's
service-breached matcher needs a real source of account domains.

The vault facts are keyed by the Client Secret (the username index is an HMAC the server can't link
to an identity), so the server can't tell which email an imported login uses.

## Decision

**Accounts table** (`accounts`, both dialects), close to PLAN §9 with these changes:

- `username_bidx` (from the vault, client-keyed) is kept so import-sourced accounts dedupe on
  `(user, domain, username_bidx)`. Two logins on the same site are two accounts.
- 2FA methods are one list (`sms`, `email`, `totp`, `push`, `hardware_key`, `passkey`). A passkey is
  a method in that list, so there is no separate `has_passkey` column. `sms_fallback` stays.
- `twofa_phone_id` and `recovery.phoneIdentityId` point at **phone identities**. Identities gain the
  `phone` type for this. Phones are never sent to breach providers (only email identities are
  checked); `monitor` is forced off for them.
- `recovery` JSON: `{ emailIdentityId, phoneIdentityId, codesStored, verified }`.
- `notes_enc` encrypts a JSON `{ notes, codesLocation }` under the user's DEK (AAD
  `accounts|notes_enc|<id>`). The recovery-codes location label is personal, so it is encrypted
  like notes.
- `tier_source` is `auto` or `user`. Auto tiers are re-suggested when `critical-domains.yml`
  changes; user-set tiers never are. `edited` records any user change.

**Sync from the vault** runs after every import, import deletion and Client Secret reset, on the
merged view from ADR 0012. New `(domain, username_bidx)` keys create accounts (`source = import`).
`vault_entries.account_id` is filled in. Import-sourced accounts that are no longer in any import
are deleted unless the user edited them; edited ones stay and show "not in your imports".
Effective 2FA methods = user-declared methods ∪ `totp` (vault entry has a TOTP secret) ∪
`passkey` (vault entry has a passkey). The vault only ever adds methods.

**Datasets** (`site_datasets`: dataset, domain, data JSON, synced_at): a weekly `datasets-sync`
job, and an admin "sync now", fetch `api.2fa.directory/v4/all.json` and
`passkeys-api.2fa.directory/v1/all.json` through egress (providers `twofa_directory`,
`passkeys_directory`, off by default). Parsers are pure functions. They keep only known method
names, `documentation` / `recovery` links, and the passkey `passwordless` / `mfa` values. **Links
are kept only if they are `https:` URLs** of at most 500 characters, because they become clickable
links in the UI. A dataset is replaced wholesale on each sync. A failed or empty parse keeps the
previous copy. Lookup tries the account domain, then its parent domains. Both datasets need an
attribution line wherever their data is shown (MIT and CC BY 4.0, see `docs/third-party.md`).

The passkeys API page describes `mfa` and `passwordless` the other way round from their names. We go
by the key names. Either value `allowed` means the site supports passkeys, which is all the
checklist needs.

**Tier suggestion:** `data/critical-domains.yml` lists critical domains by category (primary email,
password manager, banking/payments, cloud storage, registrar/DNS, mobile carrier, platform ID) and a
short `high` list. It is matched on the domain or any parent domain. Anything else is `normal`.

**Critical-account checklist** (pure function): each item is `done`, `todo` or `na`:
phishing-resistant 2FA (passkey or hardware key; `na` when the datasets say the site supports
neither), recovery codes stored offline, recovery email/phone set and confirmed as owned, and no SMS
(neither an SMS method nor an SMS fallback; `na` when SMS is the only method the site offers).

**SMS SPOF report** (pure function): accounts are grouped by the phone identity they rely on, for
SMS 2FA (method `sms` or `sms_fallback`) or as the recovery phone. SMS use with no phone chosen goes
into an "unassigned phone" group. An account is a **sole-factor** dependency when SMS is its only 2FA
method, or the phone is its only recovery route (no recovery email and no stored codes). Each phone
also has a carrier "port-out PIN / number lock" checklist item, saved as a user setting
(`settingsJson.carrierLocked: phoneIdentityId[]`).

**Service-breached wiring:** the accounts repo becomes the breach service's `AccountDomainSource`
(active accounts). Matches are written to the audit log (`breach.service_match`) until findings
(step 1.5) and notifications (step 1.7) consume them. Account rows also show the catalog breaches
whose domain matches, computed when the list is read.

## Consequences

- The inventory works without any provider turned on. The datasets only add "this site supports
  X" hints and `na` checklist items.
- Linking an imported login to an email identity stays manual, because the server can't correlate
  the two.
- A later household step (Phase 2) uses `household_id`; it stays null for now.

## Alternatives considered

- Bundling the datasets: possible under MIT / CC BY, but they change weekly. Fetching at runtime keeps
  the image small and the data fresh.
- 2FA Directory v3 (has `additional-domains`): v4 is the recommended format. Parent-domain
  lookup covers the most common subdomain cases.
- Keeping SPOF phones as free text on each account: they couldn't be grouped reliably, and phone
  numbers would be stored unencrypted.
