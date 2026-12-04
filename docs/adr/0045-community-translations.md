# 0045 — Community translations

- **Status:** accepted
- **Date:** 2026-12-04

## Context

PLAN §16 (P4): community translations. Hirz ships English and Arabic, both complete; the test suite keeps
them in parity (same keys, same ICU arguments). A volunteer translating into another language won't finish
2,000+ messages in one go, and a half-finished language must not show blank labels or broken messages.
Server-side text (notification emails, the emergency kit, MCP tool output) reads the same catalogs.

## Decision

- **Registry:** `LOCALES` in `@hirz/shared` lists every language with its native name, direction and a
  tier. `SUPPORTED_LOCALES`, the `Locale` type, `dirFor` and the pickers all derive from it. Adding a
  language is one entry there plus its catalog in `packages/i18n/src/catalogs.ts`.
- **Tiers:** `core` locales (English, Arabic) must be complete: the parity test fails otherwise.
  `community` locales may be partial.
- **Fallback per key:** `resources` holds every locale merged over English. A missing, empty, stale (key no
  longer in English) or mistyped (string where English has a group) entry falls back to the English
  message, so the web app, emails and reports always get a complete catalog. Only own properties are read.
- **Checks for every locale:** only keys English has, no empty strings, same ICU arguments as English. A
  wrong placeholder breaks a message at runtime, so it fails CI instead.
- **Disclosure:** Settings lists a community language as "name (community translation, NN%)"; the share is
  computed from the catalog. The setup wizard and header toggle list languages by native name.
- **Tooling:** `pnpm i18n:status` prints coverage per locale; `pnpm i18n:status missing <code>` prints
  the untranslated messages, in English, as a JSON file to translate.
- **Browser default:** the first browser language Hirz has, matched on the primary subtag, else English.
- **Promotion:** a community locale becomes `core` once it is complete and someone commits to keeping it
  so; from then on it is held to parity.

## Consequences

- A partial translation can be merged early and improved over time without a release ever showing a
  missing string.
- Mixed-language screens are possible for community locales; the percentage tells people what to expect.
- No locale ships with this change: the mechanism is in place, translations come from contributors
  (`docs/translating.md`). Machine-translated catalogs are not accepted as community translations.
