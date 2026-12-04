# 0047 — Browser extension

- **Status:** accepted
- **Date:** 2026-12-04

## Context

PLAN §2.13 (P4): "Browser extension (flag logins on sites without 2FA / with available passkeys)". The
information is already in Hirz: the 2FA and Passkeys Directory datasets (ADR 0013) and the user's account
inventory with the second factors in use. What the extension adds is _where_: on the site, at the moment
someone signs in. The risk is the obvious one for any extension: it sees every page the user visits.
Hirz must not become a browsing-history collector, even for its own server.

## Decision

- **Match locally.** The extension downloads a digest and compares the current tab with it in the
  browser. Page addresses are never sent to the Hirz server or anywhere else.
- **Digest:** `GET /api/v1/extension/digest`: the full 2FA Directory (domain → methods) and Passkeys
  Directory (domain → passwordless or second factor), and the user's active accounts as domain, tier and
  second factors in use. No labels, notes, identities, recovery data or ids. About 150 KB; fetched on
  connect and every 6 hours; rate-limited.
- **Authentication:** a personal API token (ADR 0040), created by the user with only the `read` scope,
  stored in `storage.local` (never synced). No cookies (`credentials: 'omit'`). Disconnecting deletes the
  token and the digest.
- **Permissions:** `storage`, `alarms` and `tabs` (to read the active tab's address, disclosed on the
  options page). Host access is optional and requested for the one Hirz origin when connecting
  (https, or http on localhost only). No content scripts: the extension never reads or changes pages.
- **What it shows:**
  - a toolbar badge, only for sites in the user's inventory: `2FA` (red for critical/high accounts,
    amber otherwise) when the account has no second factor and the site offers one; `!` when it has none
    and the site lists none; `PK` when the site supports passkeys and the account doesn't use one;
  - a popup with the site's methods, passkey support, what the user has, and a link to Accounts in Hirz.
    For sites not in the inventory it shows the public data only, and no badge.
- **Read only.** The extension never writes to Hirz. Adding an account or marking 2FA as done happens in
  the web app.
- **Packaging:** `apps/extension`, Manifest V3, built with Vite into `dist/` (about 10 KB of code), one
  manifest for Chrome/Edge (service worker) and Firefox 128+ (background script). English and Arabic
  through `_locales`; direction follows the browser language. CI builds it and keeps the folder as an
  artifact. Store publishing is out of scope for now: load it unpacked or self-sign.

## Consequences

- The server learns nothing new: the digest is the same data the Accounts page shows, minus the private
  fields, and requests don't depend on browsing.
- A stolen read token exposes the account list (domains and 2FA state). Tokens expire (default 90 days)
  and are revocable; the options page recommends read-only.
- Advice is as good as the directories and the inventory: an account Hirz doesn't know about gets no
  badge. Detecting login forms would need content scripts on every page, which this design avoids.
