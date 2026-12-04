# Connect an AI assistant (MCP)

Hirz has a read-only [Model Context Protocol](https://modelcontextprotocol.io) server (ADR 0042), so an AI
assistant can read your security posture, explain it and suggest what to fix next. It can't change anything.

## Set it up

1. In Hirz, Settings → **API tokens**: create a token with **Read** access only (call it after the
   assistant, so you can revoke it on its own). Copy it.
2. Point the assistant at `https://<your-hirz>/api/v1/mcp` with the header
   `Authorization: Bearer hirz_pat_…`. The transport is Streamable HTTP.

Claude Code:

```sh
claude mcp add --transport http hirz https://hirz.example/api/v1/mcp \
  --header "Authorization: Bearer hirz_pat_..."
```

Other clients: use their option for a remote (HTTP) MCP server with a custom header.

## Tools

| Tool              | What it returns                                                        |
| ----------------- | ---------------------------------------------------------------------- |
| `get_score`       | Your Hirz score, coverage and per-pillar scores                        |
| `explain_score`   | The findings that cost the most points                                 |
| `list_findings`   | Findings by status (`open` by default), most costly first, with titles |
| `get_weekly_plan` | This week's tasks with minutes and expected score gain                 |
| `get_checklist`   | Checklist items for your threat profile that aren't done               |
| `list_accounts`   | Your accounts: domain, importance tier and sign-in protection (2FA)    |

Each tool reads the same data your token could read from the API: never passwords, keys, your data export,
legacy contacts or anything that needs a re-auth. Titles come in your Hirz language.

## Good to know

- The assistant's provider receives what the tools return (domains, finding titles, scores). Only connect
  assistants you'd trust with that.
- Account labels and notes are text you typed; Hirz marks tool output as data, and since there are no write
  tools, nothing in it can make Hirz act.
- Revoke the token in Settings to disconnect. Token use doesn't count as activity for the Legacy switch.
