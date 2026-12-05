## What and why

<!-- One logical change. Link the issue if there is one. -->

## Checklist

- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass (and `pnpm e2e` / Go tests if touched)
- [ ] Nothing secret reaches the server, logs or third parties; new invariants have tests
- [ ] New outbound calls go through `Egress` and a declared, off-by-default provider (`docs/third-party.md` updated)
- [ ] User-facing strings added to both `en.json` and `ar.json`
- [ ] ADR added for any decision (`docs/adr/`)
- [ ] Screenshots / logs redacted (no real emails, domains, IPs, tokens)
