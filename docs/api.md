# Using the Hirz API

Hirz has a REST API. The browser uses it with a session cookie; scripts, dashboards and home automation
use a **personal API token** (ADR 0040). The OpenAPI description is served at `/api/v1/openapi.json`.

## Create a token

Settings → **API tokens**. Give it a name, choose its access and when it expires (1–365 days, default 90),
and confirm it's you. The token (`hirz_pat_…`) is shown once: copy it then. Revoke it from the same place.

- **Read**: `GET` requests: score, findings, accounts, tasks, checklist, domains, devices…
- **Change**: `POST`, `PUT`, `PATCH`, `DELETE`: add accounts, tick checklist items, acknowledge findings…

A token never reaches your keys or Client Secret wraps, your data export, account deletion, your trusted
contacts (Legacy), anything that needs a re-auth, administration routes, or other tokens. It isn't a CLI login
either: the CLI enrols a device instead ([cli.md](cli.md)).

Token use doesn't count as "being active" for the Legacy switch.

## Examples

```sh
export HIRZ_TOKEN=hirz_pat_...

# Your score (e.g. for a Homepage or Home Assistant REST sensor)
curl -s -H "Authorization: Bearer $HIRZ_TOKEN" https://hirz.example/api/v1/score

# Open findings
curl -s -H "Authorization: Bearer $HIRZ_TOKEN" 'https://hirz.example/api/v1/findings?status=open'

# Add an account (needs "Change")
curl -s -X POST -H "Authorization: Bearer $HIRZ_TOKEN" -H 'Content-Type: application/json' \
  -d '{"domain":"example.com","tier":"normal"}' https://hirz.example/api/v1/accounts
```

Errors are JSON with a `code`: `unauthenticated` (unknown, expired or revoked token), `forbidden` (the route
doesn't accept tokens, or the token lacks the access it needs), `validation`, `rate_limited`.

## AI assistants

A read token also connects an AI assistant through the MCP endpoint: see [mcp.md](mcp.md).

## Keep tokens safe

- Prefer **Read** for dashboards. A token that can change data can also change your notification channels.
- Store it like a password (a secrets file, not a repository). Hirz stores only its SHA-256 hash.
- Give each tool its own token, so you can revoke one without the others.
