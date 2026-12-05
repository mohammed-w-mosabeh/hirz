# 0055 — Pre-launch privacy audit of the repository and its history

- **Status:** accepted
- **Date:** 2026-12-05

## Context

The repository goes public. Everything ever committed (all branches and tags; here only `main`, 90
commits) becomes readable, so the history was audited for secrets and personal data before
publishing.

## Decision

**Scans** (results kept outside the repository by the maintainer):

- gitleaks 8.30.1 over `--all` history and the working tree: 8 findings, all false positives. They are
  RFC 8291 test-vector values, `*-MARKER-*`/`test-key` strings, a fixture password, and the _public_
  Ed25519 verification key in an agent test fixture. They are recorded in `.gitleaksignore` with a
  comment, so later scans stay quiet without a blanket rule.
- trufflehog 3.100.1 (release checksum verified, no verification calls) over history and tree: 4
  findings, all test values (a dummy Telegram token, `postgres://u:p@db`, and a userinfo-trick URL in an
  SSRF test).
- Manual sweep of every path ever committed and every added line for home paths, host names and
  addresses, emails, phone numbers, location and homelab details, agent session files, editor config, OS
  junk, binaries, screenshots, traces and coverage output. Nothing personal was found:
  - fixtures use `example.*` / `.test` and fictional phone ranges;
  - the PNG icons carry no metadata;
  - no `.env`, key, cookie, session, trace, video or agent-state file was ever committed;
  - the host's own LAN and VPN addresses and hostname never appear.
- Commit metadata keeps the maintainer's address, by the maintainer's decision. Authors are not
  rewritten.

**No history rewrite was needed**, so `git filter-repo` was not run and nothing needed rotating. A
bundle backup of all refs was still taken outside the repository.

**Fixed in the tree:**

- `hirz.dev` was used for problem-type URIs and four Privacy-page "terms" links. The domain was
  registered in 2023 by someone unconnected to this project and doesn't resolve, so a stranger controlled
  links shown to users. Problem types now point to `docs/problems.md#<code>` (new, generated from the
  error codes and their English messages). Provider links now point to the matching `docs/*.md` on
  GitHub; `docs/notifications.md` (new) covers webhook and email.
- `.gitignore` now also covers agent and editor state (`.claude/`, `.cursor/`, `graphify-out/`,
  `.vscode/`, `.idea/`), OS junk, key and certificate files, git bundles and test artefacts (HAR,
  traces, videos, blob reports).

## Consequences

- The published history contains no secret and no personal data beyond the commit author line.
- Problem `type` values changed. Clients branch on `code`, which is unchanged.
- If the maintainer later controls a project domain, `problemType()` and the provider links are the
  only places to update.
