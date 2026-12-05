# 0052 — Read-only tokens and MSP consent: whole-surface isolation tests

- **Status:** accepted
- **Date:** 2026-12-05

## Context

Two promises matter most once strangers run Hirz. A personal API token with only the `read` scope
(ADR 0040), which is what the MCP server (ADR 0042) and the browser extension (ADR 0047) use, must not
change anything. An MSP operator (ADR 0046), who is the instance admin, must see nothing of a client
workspace's data until the client's admin consents, and only aggregates after. The authz matrix tested
a token holding both scopes; nothing swept every route with a read-only token or looked for client data
in every response the operator can get.

## Decision

**Add `apps/server/test/scope-isolation.test.ts`; no product change was needed.**

- **Read-only token × every write route:** each non-GET route (more than 100) is called with the token.
  Each is refused with `forbidden` (`unauthenticated` on agent and posture routes, which take their own
  tokens only). A content hash of every table, plus row counts, is identical before and after.
- `tokenAllows` maps no non-GET route other than `POST /api/v1/mcp` to `read`. Public POST routes
  never mint a session from a token.
- **MCP:** `tools/list` is exactly the six read tools; each runs; unknown names (`delete_account`,
  `__proto__`, `../admin`, …) get `-32602`; other methods (`resources/*`, `prompts/*`, `sampling/*`) get
  `-32601`; a batch is refused; an argument trying to smuggle a path into the internal GET is rejected; a
  write-only token and a browser session get `forbidden`; table hashes are unchanged.
- Reads compute derived rows on first use (findings, today's score snapshot). The test warms them first,
  and checks `score_snapshots` by row count, because every score read refreshes today's row in place.
  This is accepted: the rows are derived from the user's own data and are the same whoever reads.
- **MSP:** marker strings are planted in a client's identity, account domain, label and note. The
  operator then calls every GET route their session can reach, with path ids filled from the client's
  workspace and user. Before consent no response contains a marker and the report is `403`. After
  consent the report is `200` and still no marker appears anywhere. The one allowed exception is the
  instance user list naming the client user (account administration). The operator can't issue
  invites into, or delete, a workspace that has members.

## Consequences

- A new route that writes on GET, accepts a read token for writing, or leaks a client's data to admin
  routes fails a whole-surface test, not only the route's own tests.
- The derived-data writes on read are now documented. If one ever becomes user-visible state (not a
  cache), it must move behind a write route.
