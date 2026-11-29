# 0015 — Security checklist and threat profiles

- **Status:** accepted
- **Date:** 2026-11-29

## Context

PLAN §2.5 / Phase 1 step 6: a personal security checklist seeded from
Lissy93/personal-security-checklist, stored in `data/checklist/`, translatable, plus three threat
profiles (Everyday, Elevated, High-risk) that change which items apply and the pillar weights. The
Checklist pillar is worth 10 % (PLAN §8). PLAN §18.7: every UI string is added in English and Arabic
in the same commit.

**Licence check (2026-11-29).** The upstream repository's `LICENSE` file is **CC BY 4.0** ("© Alicia
Sykes 2020"), while its README says **MIT** ("© Alicia Sykes 2024") and links to that same file. Both
licences allow redistribution and adaptation with attribution.

## Decision

- **Seed, not a copy.** `data/checklist/checklist.yaml` holds 48 items adapted from the upstream
  list, covering its sections (authentication, browsing, email, messaging, social media, networks,
  mobile, computers, finance, human aspect, physical security), plus Hirz-specific items such as the
  carrier port-out PIN. The wording is our own, shortened, and lives in the i18n catalogs
  (`checklist.items.<key>.title|details`, en + ar). The YAML holds only keys and metadata. All 258
  upstream items can't be translated to the same standard in one step. More can be added later, and
  custom items are a P3 feature.
- **Licensing is handled conservatively:** we meet the stricter CC BY 4.0 terms (creator, notices,
  licence link, source link, a statement that the material was adapted) and also keep the MIT notice.
  This attribution is in `data/checklist/README.md`, `docs/third-party.md` and the Checklist page
  footer.
- **Item metadata:**
  - `priority`: `essential`, `optional` or `advanced`.
  - `profiles`: defaults from priority — essential applies to every profile, optional to Elevated and
    High-risk, advanced to High-risk only. An item can override this.
  - `weight`: defaults to essential 3, optional 2, advanced 1.
  - `effortMinutes`.
  - `auto` (optional): auto-check key.
- **Auto-checks** come from Hirz's own facts, so an item can't be ticked by hand while the data
  contradicts it:
  - `vault_imported`: at least one import.
  - `unique_passwords`: imports exist and no reuse group has more than one entry.
  - `twofa_critical`: every active critical account has a 2FA method.
  - `phishing_resistant_critical`: every active critical account has a passkey or security key.
  - `recovery_codes_critical`: every active critical account has recovery codes stored.
  - `breach_monitoring`: a monitored email identity exists.
  - `carrier_lock`: at least one phone identity, and all of them carrier-locked.

  An auto-check that passes shows the item as done ("detected by Hirz"). One that doesn't pass falls
  back to the user's answer.

- **Storage:** items stay in memory, loaded from YAML at startup and validated with Zod: unknown
  sections or keys fail the boot. Only `checklist_progress (user_id, item_key, state, updated_at)` is
  stored, so there is no `checklist_items` table (unlike PLAN §9) and changing the YAML needs no
  migration.
- **Scoring:** each applicable item whose state is `todo` is a `checklist_item` finding (subject
  `checklist_item:<key>`, severity = weight / 3, tier normal). Its effort comes from the item.
  - The pillar cap is Σ weight / 3 over applicable items not marked `na`.
  - The pillar has data only once the user has answered at least one item that applies to their
    profile themselves. Auto-checks don't count: otherwise a vault import, which ticks "use a password
    manager", would pull a never-opened checklist of mostly to-do items into the score.
  - Resolving the finding marks the item done, ignoring it marks it `na`, and reopening sets it
    back to `todo`.
- **Threat profiles:** the existing `users.threat_profile` and `PATCH /me`. The profile can be chosen
  on the Checklist page and in Settings. It changes which items apply and the pillar weights through
  `PROFILE_MULTIPLIERS` (ADR 0014).

## Consequences

- One Checklist pillar point traces to one item. The weekly plan limits checklist tasks to two
  per week, like every other kind.
- Adding an item means adding a YAML entry and two strings. The i18n test fails if a string is
  missing.

## Alternatives considered

- Fetch the upstream YAML at runtime: the text would be English-only and untranslatable, and the
  wording would change underneath us.
- Bundle all 258 items in English with Arabic "later": violates PLAN §18.7.
