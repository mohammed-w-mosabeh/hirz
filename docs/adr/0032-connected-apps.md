# 0032 — Connected-apps review

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.9 (P3): "Guided review of OAuth-connected apps (Google, Microsoft, GitHub, Meta, Apple, X) with
deep links; optional client-side parsing of Google Takeout; GitHub API via user-provided token (authorized
apps/installations where the API allows)."

## Decision

**Guided, not automated.** None of these platforms lets a third party list a user's connected apps with a
token a person can easily create, so Hirz links straight to each platform's own pages
(`PLATFORM_DEFS`: Google third-party connections and devices; Microsoft consents and work/school apps;
GitHub authorized OAuth apps, installed GitHub Apps, keys and tokens; Facebook and Instagram apps; Sign in
with Apple; X connected apps). The user reviews there and marks the review done here, optionally with how
many apps they removed and kept. The URLs come from the platforms' known settings paths; they weren't fetched (every page needs a sign-in), so they need checking by hand and again whenever a platform moves them. They're data in one place.

**Table `app_reviews`** (user, platform → reviewed_at, removed, kept). Counts only: no app names are
asked for or stored. Exported and purged with the user's data.

**Due.** A platform is relevant when an active account in the inventory is on one of its domains
(subdomains included). A relevant platform never reviewed, or reviewed more than 180 days ago, raises
`apps_review_due` (identity pillar, 0.25, 15 min), subject type `platform`, tier = the highest tier of the
user's accounts there.

**GitHub key check, one shot.** GitHub's API no longer lists a user's authorized OAuth apps to personal
tokens (the Authorizations API was removed), and `/user/installations` needs a GitHub App user token. What
a personal token _can_ read is the keys that act as the user: SSH authentication keys
(`/user/keys`), SSH signing keys and GPG keys. `POST /api/v1/connected-apps/github/check {token}` sends
those four GETs through the egress module (new provider `github_api`, host `api.github.com` only, category
`accounts`, marked personal, off by default) and returns titles, SHA-256 fingerprints (as
`ssh-keygen -lf` prints them), creation and last-use dates, and which lists the token couldn't read.
**The token is not stored, logged or returned**; key material and the profile beyond the login are
dropped. Token format is validated (`ghp_…`, `github_pat_…` and the other GitHub prefixes) so random text
isn't sent. Rate-limited (5/min) and audited without the token.

**Google Takeout parsing: not done.** I couldn't confirm a Takeout product that lists third-party app
access in a stable format, so there's nothing reliable to parse; the history import (ADR 0029) already
covers Takeout for account discovery.

## Consequences

- New provider category "Account checks" on the Privacy page.
- Accounts on these platforms now carry a twice-yearly review task.

## Alternatives considered

- **Storing the GitHub token for periodic checks:** would keep a credential that can read the user's
  keys (and often more, with classic tokens); not worth it for a twice-yearly check.
- **Asking users to list each app:** detailed, but tedious and it would store a list of the services
  they use; counts are enough to show progress.
