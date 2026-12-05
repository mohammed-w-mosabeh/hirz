# 0051 — Browser extension: permission review and a test that nothing about browsing leaves

- **Status:** accepted
- **Date:** 2026-12-05

## Context

ADR 0047 promised that the extension compares page addresses with a local digest and sends nothing
about browsing anywhere. Before the repository goes public that promise needed a test, not only a
code reading, and the permission list needed a second look.

## Decision

**Permissions stay `storage`, `alarms`, `tabs`; optional host access for the one Hirz origin.**

- `tabs` is the only sensitive one. `activeTab` was considered and rejected: it grants the tab's
  address only after the user clicks the toolbar button, so the badge (the feature) could not warn on
  its own. Without `tabs` and without host access the extension can't read any address.
- `optional_host_permissions` (`https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`) is only the
  set the browser lets us _ask_ for; options.ts requests exactly `<server origin>/*` when connecting.
- No content scripts, `web_accessible_resources`, `externally_connectable` or `host_permissions`; CSP
  `script-src 'self'`.

**Proof** (`apps/extension/test/no-leak.test.ts`):

- **Runtime:** the real `background.ts` runs against a fake `chrome` API and a fetch spy (XHR,
  WebSocket and EventSource throw if touched) while the test opens tabs on sensitive-looking pages and
  fires install, activate, update, alarm and startup events. The badge reacts, and every request is the
  same `GET <server>/api/v1/extension/digest` with no body, `credentials: 'omit'`, and none of the
  visited hosts, paths or queries anywhere in URL or headers. Before a server is connected there are no
  requests at all.
- **Static:** across the shipped sources there is exactly one `fetch` call site (`fetchDigest`, fixed
  path) and no XHR, WebSocket, EventSource, beacon, `importScripts`, image pixel, `chrome.scripting`,
  `webRequest`, `history`, `cookies`, external messaging, `postMessage`, `eval` or `new Function`; the
  HTML pages load only local files.

## Consequences

- Adding a second network call, a content script or a broader permission fails a test and has to be
  argued in a new ADR.
- The proof covers our code. It can't cover the browser itself or other extensions, which the options
  page already says.
