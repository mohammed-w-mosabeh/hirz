# Browser extension

Shows on the site you're on whether your account there has two-factor sign-in, and whether the site
supports passkeys (ADR 0047). The comparison happens in your browser: Hirz never learns which pages you
visit.

## Install

Build it (or download the `hirz-extension` artifact from a CI run):

```sh
pnpm --filter @hirz/extension build    # → apps/extension/dist
```

- **Chrome / Edge / Brave:** `chrome://extensions` → Developer mode → _Load unpacked_ → choose
  `apps/extension/dist`.
- **Firefox 128+:** `about:debugging` → This Firefox → _Load Temporary Add-on_ → choose
  `apps/extension/dist/manifest.json` (for permanent use, sign it with `web-ext sign`).

## Connect

1. In Hirz: Settings → API tokens → create a token with only the **read** scope.
2. Open the extension's options, enter your Hirz address (https; http only for localhost) and the token,
   and allow access to that one server when the browser asks.

The extension then downloads public 2FA/passkey data and your account list (site, importance, 2FA in
use; never names, notes or recovery details) and refreshes it every 6 hours.

## What the badge means

Only shown for sites in your Hirz accounts:

| Badge | Meaning                                                                                |
| ----- | -------------------------------------------------------------------------------------- |
| `2FA` | Your account has no second factor and the site offers one. Red for important accounts. |
| `!`   | No second factor, and the site doesn't list any: make sure the password is unique.     |
| `PK`  | The site supports passkeys and your account doesn't use one yet.                       |

Click the icon for details. **Disconnect** in the options removes the token and all data from the
browser; revoke the token in Hirz as well if you no longer use it.
