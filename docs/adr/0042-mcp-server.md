# 0042 — Read-only MCP server

- **Status:** accepted
- **Date:** 2026-12-04

## Context

PLAN §2.13 (P4): "MCP server (read-only scope) so an AI assistant can read posture and suggest tasks".
Personal API tokens (ADR 0040) already give scripts read access. An assistant (Claude Desktop, Claude Code,
other MCP clients) needs the same data as named tools with readable text.

## Decision

**Where.** `POST /api/v1/mcp` on the Hirz server, MCP Streamable HTTP transport, stateless: each request
is one JSON-RPC message answered with `application/json` (no SSE, no session id). `GET` and `DELETE` get 405. Supported protocol versions: 2025-11-25, 2025-06-18, 2025-03-26 (the client's if supported, else the
latest). Methods: `initialize`, `ping`, `tools/list`, `tools/call`; notifications get 202. Hand-written
(about 200 lines): the transport is small and a new dependency isn't worth it.

**Auth.** A personal API token with the `read` scope, as `Authorization: Bearer hirz_pat_…`. Nothing else:
browser sessions, CLI device tokens and write-only tokens get `forbidden`/`unauthenticated`. `tokenAllows`
maps this one POST route to the `read` scope. A request with an `Origin` other than Hirz's is refused (the
existing Origin check), which the MCP spec asks for against DNS rebinding.

**Tools (read-only).** `get_score`, `explain_score`, `list_findings` (status, limit), `get_weekly_plan`,
`get_checklist` (open items), `list_accounts`. Each one calls the matching existing `GET` route internally
with the caller's own token, so a tool can never return more than the token could fetch with `curl`, and
the authz matrix already covers those routes. Results are text: a short readable summary (finding titles
rendered from the English catalog, or the user's locale) followed by the JSON. Reuse groups are never
included (the routes don't return them). Titles use `intl-messageformat` on the server, the version the web
app already ships (ICU plurals), so no new package enters the lockfile.

**Prompt injection.** Labels, notes and site names come from the user and from external datasets; the tool
results say they are data. The server never acts on them, and with no write tools there's nothing an
injected instruction could make Hirz do.

**Rate limit.** 120 calls a minute per token address, like other read routes.

## Consequences

- To connect: create a read token in Settings, then configure the client with the URL and the header
  (`docs/mcp.md`).
- Suggesting tasks is the assistant's job, from `get_weekly_plan` and `list_findings`; Hirz adds no
  write path for it.

## Alternatives considered

- **stdio server in the CLI (`hirz mcp`):** works with desktop clients but needs the CLI installed and
  enrolled; the HTTP endpoint works from any client that can send a header. Could be added as a thin proxy.
- **The official TypeScript SDK:** more surface (SSE, sessions, resumability) than a stateless read-only
  server needs.
- **Write tools (acknowledge findings, tick items):** out of scope for "read-only"; a later ADR if wanted.
