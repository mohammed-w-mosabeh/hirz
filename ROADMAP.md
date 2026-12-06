# Roadmap

Hirz v0.1.0 covers Phases 0–4 of [`PLAN.md`](PLAN.md). This page lists what is next and what was
deliberately left out, with the decision record behind each item. Nothing here has a date. Ideas and
votes are welcome in issues.

## Before 1.0

- **External security review.** Hirz has not been audited. Reviews of the vault import, key handling
  and agent are the most useful ([`docs/threat-model.md`](docs/threat-model.md), [SECURITY.md](SECURITY.md)).
- **Public demo instance** with fictional data, using the existing read-only demo mode (ADR 0018).
- **Translations** beyond English and Arabic ([`docs/translating.md`](docs/translating.md), ADR 0045).
- **Browser extension in the stores**; for now it is loaded unpacked or self-signed (ADR 0047).

## Waiting on something outside Hirz

- **Phone number exposure.** No provider offers a usable, lawful lookup; phone identities are kept for
  SIM-swap advice only (ADR 0023).
- **Google connected apps.** No Takeout product lists third-party app grants in a form we could confirm
  (ADR 0032). GitHub is supported.

## Possible later

- Instance-wide named profiles an admin defines for everyone; per-user overrides exist today (ADR 0037).
- Device check-ins that also confirm backups, Find My and support status (ADR 0030).
- ARP scanning in the agent; it needs libpcap and `NET_RAW`, so mDNS/SSDP/IGD are used instead (ADR 0024).
- XposedOrNot's own breach catalogue alongside HIBP's (ADR 0011).

## Not planned

From [`PLAN.md` §3](PLAN.md): no password manager or authenticator, no credit monitoring or insurance, no
scanning of assets you don't own, no brute forcing or login attempts, no dark-web scraping, no paid
automated data-broker removal, and no telemetry.
