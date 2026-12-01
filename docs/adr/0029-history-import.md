# 0029 — Account domains from browser history (Google Takeout and others)

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.3 (P3): "Import account domains from Google Takeout / browser history export (parsed
client-side)." Browsing history is among the most sensitive data a person has; the inventory only
needs the names of sites where they have an account.

## Decision

**Parsed in the browser, only ticked domains leave.** `parseHistory` (`@hirz/importers`) reads the file
and returns per-hostname visit counts plus an "account page" count; full URLs, titles and times are
dropped inside the function. `historyCandidates` (`@hirz/analysis`) groups hostnames by registrable
domain (Public Suffix List, ICANN section; IPs and non-public names dropped) and removes domains already
in the inventory. The user ticks sites; only those domain names go to the server.

**Formats** (detected, no picker):

- Google Takeout Chrome `BrowserHistory.json` (`{"Browser History": [{url, …}]}`);
- Takeout My Activity JSON (`[{titleUrl, …}]`) or a JSON list of URL strings;
- Safari "Export Browsing Data" `History.json` (`{history: [{url, visit_count}]}`), using `visit_count`;
- either JSON inside a zip: the first entry named `BrowserHistory.json` or `History.json` (the zip
  reader from ADR 0012 now accepts a name predicate);
- anything else: every `http(s)://` URL in the text (CSV/text exports from history extensions, Firefox
  add-ons). Firefox's `places.sqlite` isn't read (would need SQLite in the browser).

Limits: 200 MB file, 150 MB inflated entry, 2 million URLs. Takeout archives that hold more than
Chrome are often bigger than that; the UI says to export only Chrome or to pick the JSON file.

**Ranking.** A URL "looks like an account" when its host starts with `accounts.`, `login.`, `auth.`,
`id.`, `sso.`, `my.` … or its path has a segment such as `login`, `sign-in`, `account`, `settings`,
`security`, `billing`, `checkout` (whole segments only, so `/logistics` doesn't count). Sites with such a
visit are listed first and preselected; the rest are shown on request, by visits.

**Bulk endpoint.** `POST /api/v1/accounts/bulk {domains (1–500), identityId?}` creates `manual`
accounts with auto-suggested tiers, skipping domains already present (not deleted) and duplicates,
within the 5000-account cap; one audit entry `account.bulk_add` with the count only. Strict schema: the
request can't carry anything but domains and the identity reference.

## Consequences

- No new provider or network call; the history file never reaches the server, logs or backups.
- Parsing runs on the main thread; a large file may freeze the page for a few seconds. A worker can be
  added later if that matters.
- The account heuristic is English-centric (path words); non-matching sites are still listed, just not
  preselected.

## Alternatives considered

- **Upload and parse on the server:** simpler, but would send full browsing history; rejected.
- **Sending all domains and filtering server-side:** still discloses every visited site; rejected.
- **Reading Takeout's "Saved passwords":** that's a password export, already handled by ADR 0012.
