# 0027 — Blast-radius graph

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.3 (P3): "which accounts can reset which (email X recovers 34 accounts → protect it first).
Recovery edges come from account → identity links and declared recovery methods." The stack table
names React Flow for the drawing.

## Decision

**Graph** (`accounts/blast.ts`, pure). Nodes are the user's email and phone identities and their
active accounts. Edges point from the controller to what it controls:

| Edge       | From → to                | Source                                                                                                                                      |
| ---------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `login`    | identity → account       | the account's sign-in identity                                                                                                              |
| `recovery` | identity → account       | declared recovery email / phone                                                                                                             |
| `mailbox`  | account → email identity | the address's domain equals the account domain, or a known mail provider maps to it (gmail.com → google.com, outlook.com → microsoft.com …) |
| `carrier`  | account → phone identity | the **only** account in the `carrier` category                                                                                              |
| `vault`    | account → account        | the **only** `password_manager` account, to every account seen in the vault                                                                 |
| `sms_2fa`  | phone → account          | an SMS second factor. Drawn, but **not counted**: a factor alone doesn't reset an account                                                   |

- When there are two carriers or two password managers, Hirz can't tell which controls what, so it
  draws none of those edges.
- **Reach** is the number of accounts reachable through counted edges (BFS, transitive), with critical
  accounts counted separately. **Hubs** are nodes that reach at least 2 accounts, ordered by critical
  reach, then reach.
- `GET /api/v1/accounts/blast-radius` returns the graph. The owner sees their own identity values,
  which are decrypted with their key as on the Identities page.

**Finding** `crit_blast_hub` (critical pillar, 0.5): an active account that isn't tier critical but
reaches at least 5 accounts or at least 1 critical account. The fix is to mark it critical, which
brings in its hardening checklist (ADR 0013).

**UI:** a "Blast radius" card on the Accounts page.

- The **ranked list** of the top 8 hubs is the content.
- Choosing a hub draws its two-level neighbourhood as a small layered SVG (columns joined by lines,
  critical accounts in red, at most 12 per column). The SVG has an `aria-label` summary.

## Alternatives considered

- **React Flow** (as in the PLAN stack table): a large dependency and an interactive canvas that is hard
  to make accessible and to read in RTL. The question users need answered is "what do I protect first",
  which a ranked list answers; a full free-form graph of hundreds of accounts wouldn't be readable.
  This deviates from the stack table on purpose.
- **Counting SMS 2FA as control:** it would inflate every phone's reach. SIM-swap risk is already
  covered by the SMS single-point-of-failure report.
