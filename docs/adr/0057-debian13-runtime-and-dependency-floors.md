# 0057 — Debian 13 runtime images and security floors for transitive dependencies

- **Status:** accepted
- **Date:** 2026-12-05

## Context

The first CI run on GitHub-hosted runners failed only at the Trivy gate (ADR 0056). It found one
critical and six high OpenSSL CVEs (`libssl3` 3.0.18) in `gcr.io/distroless/nodejs22-debian12`. The
digest we pinned was already the newest one for that tag: distroless now ships fixes for Debian 13
first, so moving to a newer Debian 12 digest was not an option.

Dependabot also opened alerts against the lockfile: nodemailer below 10.1.4 (a runtime dependency), and
cross-spawn, glob, minimatch, terser and esbuild, which reach us only through dev tooling (eslint,
workbox-build, drizzle-kit, vite).

## Decision

- Runtime images move to `gcr.io/distroless/nodejs22-debian13:nonroot` (server) and
  `gcr.io/distroless/static-debian13:nonroot` (agent), still pinned by digest. Node stays on 22. The
  build stage stays on bookworm: the better-sqlite3 prebuilds and the Go static binary need a glibc no
  newer than the runtime's (bookworm has 2.36, trixie 2.41), so the image still works.
- nodemailer goes to 10.1.4.
- `pnpm-workspace.yaml` gets `overrides` that set a minimum version for each vulnerable transitive
  package (cross-spawn ≥ 7.1.1, glob ≥ 14.0.6, minimatch ≥ 11.0.10 for 7.x–11.x consumers, terser ≥ 5.51.3,
  esbuild ≥ 0.25). Each entry comes out once its parent package ships the fix on its own.

## Consequences

- The image passes the Trivy HIGH/CRITICAL gate again. Renovate keeps the debian13 digests up to date.
- Overriding workbox-build's glob (11 → 14) and drizzle-kit's esbuild (0.18 → 0.25) crosses major
  versions. CI's `pnpm -r build` exercises workbox-build. drizzle-kit isn't run in CI, so it was checked
  by hand: `pnpm --filter @hirz/db generate` runs cleanly and reports no schema changes.

## Amendment (same day): two accepted findings

The debian13 image still had `libssl3t64` 3.5.9, and two HIGH QUIC denial-of-service CVEs
(CVE-2026-107494, CVE-2026-124709) are fixed only in 3.5.10, which distroless had not yet shipped.
These were checked against the built image: the `node` binary has no dynamic libssl/libcrypto
dependency (it statically links its own OpenSSL), the better-sqlite3 prebuild does not link it either,
and `require('node:quic')` fails with `ERR_UNKNOWN_BUILTIN_MODULE` on Node 22.23.5. So nothing can reach
the vulnerable code. `.trivyignore` lists exactly these two CVEs, with an expiry of 2027-01-15: if the
base image hasn't caught up by then, CI fails again. Renovate's digest bump should land before that.

## Amendment: production dependencies built in the install step

The `prod-deps` stage reinstalled the server's production tree with `--offline`, relying on the pnpm
store and metadata cache mounts filled by the earlier install. Cache mounts aren't part of the layer cache
exported to GitHub Actions. On a code-only change, the install layer came from cache while `prod-deps`
reran against empty mounts, and failed (`ERR_PNPM_NO_OFFLINE_META`). The production tree is now installed
in the same `RUN` as the online install (into `/prod`), so both are cached, or rebuilt, together.

