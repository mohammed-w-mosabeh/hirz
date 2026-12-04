# Pro / MSP mode

For someone who looks after several households or small offices from one Hirz server: an IT
consultant, a managed-service provider, the family's tech person (ADR 0046).

## Turn it on

Admin → Workspaces → **Pro / MSP mode**. Enter your name or company (required), a contact line and an
accent colour, and optionally a logo (PNG or JPEG, up to 64 KB; SVG isn't accepted). Your branding then
appears at the top of every printed posture report and emergency kit on this server.

## Workspaces

A workspace is a household that you create for a client without joining it.

1. **New workspace**: enter the client's name. Hirz shows a one-time invite link for the client's first
   admin, valid for 7 days. The invite page names you (your brand) as the inviter.
2. The client's admin accepts and invites their own people as usual (Family page).
3. While nobody has accepted, you can issue a new admin invite (the old link stops working) or delete
   the workspace. Once the client has an admin you can do neither: the client decides who joins and
   whether the workspace is deleted.

## What you see

Without the client's consent: the workspace name, member counts, and whether an admin has joined.

A household admin can turn on **Share this overview with {you}** on the Family page (this needs a fresh
sign-in; every member sees whether it's on, and turning it on or off is audited). Then you can open and
print a **client report**: overall score and coverage, the 90-day trend, open issues by severity and the
most common issue types. Never member names, per-member scores, finding details, accounts, domains or
addresses. Each report you open is recorded in the audit log.

## Isolation

All workspaces live in one database, protected by one master key. If you need separation between
clients (contracts, regulation, very different trust levels), run one Hirz instance per client, for
example one Helm release each (`docs/kubernetes.md`).
