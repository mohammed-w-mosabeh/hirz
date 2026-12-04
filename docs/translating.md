# Translating Hirz

Hirz ships in English and Arabic. Other languages are community translations: they can be partial, and
anything not translated yet shows in English (ADR 0045).

## Start a language

1. Add the language to `LOCALES` in `packages/shared/src/constants.ts`:

   ```ts
   { code: 'fr', nativeName: 'Français', dir: 'ltr', tier: 'community' },
   ```

   `code` is a BCP 47 primary language subtag (`fr`, `de`, `ur`, `fa`, …). Use `dir: 'rtl'` for
   right-to-left scripts.

2. Create `packages/i18n/src/locales/fr.json` containing `{}` and register it in
   `packages/i18n/src/catalogs.ts`:

   ```ts
   import fr from './locales/fr.json' with { type: 'json' };
   export const catalogs = { en, ar, fr };
   ```

3. Get the messages to translate:

   ```sh
   pnpm i18n:status missing fr > /tmp/fr-todo.json
   ```

   Translate the values (never the keys) and merge them into `fr.json`. You can send part of the file
   at a time.

4. Check:

   ```sh
   pnpm i18n:status          # coverage per language
   pnpm vitest run packages/i18n
   ```

## Rules

- **Placeholders stay as they are.** `{name}`, `{count}` and the ICU plural blocks
  (`{count, plural, one {# item} other {# items}}`) must keep the same argument names; translate only the
  text inside the plural branches and add the plural categories your language needs (`zero`, `two`, `few`,
  `many`). The tests fail if an argument is missing or renamed.
- **No empty strings.** Leave a message out instead; it then shows in English.
- **No HTML.** Messages are plain text.
- **Plain, calm language.** Hirz explains security to people who aren't experts: short sentences, no
  scare words, the same terms for the same things throughout.
- **Translate by hand.** Machine-translated catalogs aren't accepted; a tool can help a translator, not
  replace one.
- Product names (Hirz/حِرز, Have I Been Pwned, …) stay as they are written unless the language has an
  established spelling.

## Keeping up

When English changes, new keys appear in `missing` again and removed keys are ignored. Settings shows the
language as "community translation, NN%" until it is complete. A complete language that someone will keep
up to date can become `core`, which makes the tests require every message.
