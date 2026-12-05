# 0058 — No BuildKit provenance: it publishes the pusher's email

- **Status:** accepted (amends 0056)
- **Date:** 2026-12-05

## Context

The pre-publication sweep of the Actions logs found the maintainer's private account email in the CI
Docker job. docker/build-push-action prints the build's metadata, and BuildKit's provenance
attestation (even in the default `min` mode) copies the whole GitHub event payload into
`invocation.environment.github_event_payload`. For a push event, that payload includes `pusher.email`
and `repository.owner.email`. The same provenance goes into the `.dockerbuild` build-record artifact
the action uploads. In the release workflow it would also be pushed to GHCR next to every public image
(`provenance: mode=max`, ADR 0056).

Once the repository is public, Actions logs and artifacts are public too. Images and their
attestations are public from the first release.

## Decision

- Every `docker/build-push-action` step sets `provenance: false`. The jobs set
  `BUILDX_METADATA_PROVENANCE=disabled`, `DOCKER_BUILD_RECORD_UPLOAD=false` and
  `DOCKER_BUILD_SUMMARY=false`, so no provenance is printed, uploaded or summarised.
- Releases get their provenance from `actions/attest-build-provenance` instead (pinned by SHA). It
  produces a SLSA v1 statement signed through Sigstore and pushed to the registry. The statement names
  the repository, workflow, ref, commit and runner, and carries no event payload. cosign signatures and
  the SPDX SBOM attestation (ADR 0056) are unchanged. Verify the build provenance with:

  ```sh
  gh attestation verify oci://ghcr.io/mohammed-w-mosabeh/hirz:<version> --repo mohammed-w-mosabeh/hirz
  ```

- The run logs and build-record artifacts that already contained the payload were deleted before the
  repository was made public.

## Consequences

- Images still carry verifiable provenance (who built them, from which commit and workflow), without
  personal data.
- If a workflow adds a new build-push-action step, it must turn provenance off as well. Re-enabling it
  would again publish whoever pushed the tag.
