# 0059 — Making the repository public

- **Status:** accepted
- **Date:** 2026-12-05

## Context

The repository became public on 2026-12-05, after the pre-launch hardening (ADRs 0049–0054), the
privacy audit of the full history (ADR 0055) and the repository hardening (ADRs 0056–0058). Some
GitHub settings only exist for public repositories, so they couldn't be applied beforehand.

## Decision

Applied before the visibility change (and verified through the API):

- `main` protected: pull requests required (0 approvals: one maintainer), the six CI jobs required and
  up to date (`strict`), conversations resolved, linear history, no force pushes or deletion,
  administrators included.
- Wiki disabled. It was empty, and a public wiki is editable by any signed-in user. Documentation lives
  in `docs/`.
- The one Actions run whose logs and build records contained the push-event payload (ADR 0058) deleted.
  Every other run log and artifact was downloaded and checked.
- CI green on GitHub-hosted runners, gitleaks and trufflehog clean over all refs.

Applied immediately after:

- Secret scanning and push protection; Dependabot alerts and security updates (already on);
  private vulnerability reporting; CodeQL code scanning (the existing advanced-setup workflow now
  uploads results).
- Workflows from forks wait for approval for **all** external contributors, not only first-timers.
- Non-provider secret patterns and validity checks need GitHub Advanced Security and stay off.

Community files: CONTRIBUTING, CODE_OF_CONDUCT (Contributor Covenant 2.1 by reference), issue forms
(blank issues off, security reports redirected to private reporting), a PR template, and an expanded
SECURITY.md.

## Consequences

- The maintainer works through pull requests too.
- Container images appear on GHCR from the first `v*.*.*` tag (ADR 0056/0058). Until then, the install
  guides tell users to build from source.
