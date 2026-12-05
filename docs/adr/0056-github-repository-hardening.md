# 0056 — GitHub repository hardening and signed releases

- **Status:** accepted
- **Date:** 2026-12-05

## Context

The repository goes public. Its CI runs on pull requests from strangers, its images will be pulled by
people trusting them with password-derived data, and every third-party action in a workflow runs with
the workflow's token.

## Decision

**Workflows**

- Every action is pinned to a full commit SHA, with the release in a comment. Each SHA was checked to be
  reachable from the action's default branch (or, for `setup-go`, its `releases/v5` branch), so a moved
  or force-pushed tag can't swap the code. Older majors whose release commits weren't on any branch
  moved to their current major: checkout v7, setup-node v7 (automatic cache off), codeql-action v4,
  cosign-installer v4. Renovate's `helpers:pinGitHubActionDigests` keeps the pins current.
- `persist-credentials: false` on every checkout; top-level `permissions: contents: read`. Jobs widen
  only what they need (`security-events: write` for CodeQL; `packages: write` and `id-token: write`
  for releases).
- No `pull_request_target` and no `${{ }}` interpolation of untrusted input in shell.

**Releases** (`.github/workflows/release.yml`): on a `v*.*.*` tag it builds `hirz` and `hirz-agent`
for linux/amd64 and linux/arm64 and pushes them to `ghcr.io/<owner>/…` with BuildKit provenance. It then
signs each digest with cosign keyless (GitHub OIDC → Sigstore Fulcio/Rekor), attests an SPDX SBOM, and
verifies both against the exact workflow identity before finishing. A manual run is a dry run by
default: it builds both images for both platforms and pushes nothing. Verify an image with:

```sh
cosign verify ghcr.io/mohammed-w-mosabeh/hirz:<version> \
  --certificate-identity-regexp '^https://github.com/mohammed-w-mosabeh/hirz/.github/workflows/release.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

**Repository settings** (applied through the API, recorded here):

- secret scanning, push protection, Dependabot alerts and security updates, private vulnerability
  reporting;
- default `GITHUB_TOKEN` read-only, and Actions may not approve pull requests;
- fork pull requests need approval before workflows run for first-time contributors;
- `main` protected: changes through pull requests, required status checks, no force pushes or deletion,
  linear history; administrators included.

## Consequences

- A compromised action tag no longer reaches our CI; updates arrive as reviewable Renovate PRs.
- Users can verify that an image was built by this repository's release workflow from a tagged commit.
- The maintainer also works through pull requests.
