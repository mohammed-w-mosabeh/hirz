# Contributing to Hirz

Thanks for helping. Hirz handles derived facts about people's passwords, accounts and homes, so the bar
for changes that touch secrets is high. That bar is part of what makes it worth running.

## Before you start

- **Security bugs:** don't open an issue. Report them privately (see [SECURITY.md](SECURITY.md)).
- **Bigger changes:** open an issue first. A new provider, a schema change, anything that changes what
  leaves the browser or the server, or a new dependency: agree on the approach before writing code.
- **Small fixes** (typos, translations, clear bugs) can go straight to a pull request.

## Development setup

```bash
corepack enable && pnpm install
pnpm --filter @hirz/web build
HIRZ_PUBLIC_URL=http://localhost:8080 HIRZ_DATA_DIR=./data-dev pnpm --filter @hirz/server start
pnpm --filter @hirz/web dev        # Vite on :5173, proxies /api to :8080
```

The server runs TypeScript directly through Node's type stripping (Node ≥ 22.18). The agent is Go
(`agent/`, Go 1.24).

## Checks

All of these must pass, and CI runs the same ones:

```bash
pnpm lint && pnpm typecheck && pnpm test     # unit tests, with coverage thresholds
pnpm --filter @hirz/web build && pnpm e2e     # Playwright (serves apps/web/dist)
(cd agent && go vet ./... && go test -race ./...)
```

Optional Postgres for tests: `docker compose -f docker/compose.test.yml up -d`, then
`HIRZ_TEST_PG_URL=postgres://hirz:hirz@127.0.0.1:55432/hirz_test pnpm test`.

## Rules for changes

- **Plaintext secrets never reach the server.** Vault exports are parsed in the browser's worker. Only
  derived facts are sent: strength, k-anonymous breach matches, HMAC reuse tags. A change that weakens
  this will not be merged. If you touch the import path, add a test that proves nothing secret leaves.
- **Every secret-handling invariant has a test.** New encryption, new egress, new token scopes: test the
  failure path, not only the happy path.
- **Outbound requests go through `Egress`** and through a provider declared in
  `packages/shared/src/providers.ts`. That provider is off by default, and its terms are recorded in
  [docs/third-party.md](docs/third-party.md). Lint forbids raw sockets elsewhere.
- **Decisions get an ADR** in [`docs/adr/`](docs/adr), numbered after the last one. Keep it short:
  context, decision, consequences.
- **User-facing strings** go in `packages/i18n/src/locales/en.json` _and_ `ar.json` in the same commit
  (Arabic is right-to-left; check the layout). For other languages see
  [docs/translating.md](docs/translating.md).
- **Dependencies:** as few as possible. Each one must have a license compatible with AGPL-3.0, and data
  sources are listed in `docs/third-party.md`. New releases have to age before pnpm installs them (see
  `pnpm-workspace.yaml`).
- **CI workflows:** actions are pinned to a full commit SHA. Docker builds keep `provenance: false`
  ([ADR 0058](docs/adr/0058-no-buildkit-provenance.md)). Never interpolate untrusted input into `run:`.

## Pull requests

- One logical change per PR, with a title in the conventional-commit style (`fix:`, `feat:`, `docs:`, …).
- `main` is protected: changes land through PRs with green CI and linear history.
- Workflows from first-time contributors wait for a maintainer to approve them before they run.
- By contributing you agree that your work is licensed under [AGPL-3.0-only](LICENSE).

## Code of conduct

Everyone taking part agrees to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
