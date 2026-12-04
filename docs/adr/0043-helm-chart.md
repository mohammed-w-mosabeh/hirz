# 0043 — Helm chart

- **Status:** accepted
- **Date:** 2026-12-04

## Context

PLAN §2.13 (P4) and §6 ("Helm later"): a Helm chart for people who run Kubernetes (k3s on a Pi, a homelab
cluster). Hirz is one stateful process: SQLite by default, its own job scheduler, auth backoff in memory.

## Decision

**Chart** in `deploy/helm/hirz`, Helm 3, no dependencies.

- **One replica, `Recreate`.** Not configurable: two pods would run every scheduled job twice and split
  backoff state. Postgres doesn't change that.
- **Data:** a PVC (ReadWriteOnce, kept on uninstall with `helm.sh/resource-policy: keep`, since it may hold the
  generated master key), or an existing claim, or `emptyDir` for trying it out.
- **Master key:** `masterKey.existingSecret` mounts a Secret file and sets `HIRZ_MASTER_KEY_FILE`
  (recommended); otherwise Hirz generates it in the volume, and the install notes say how to back it up.
  The chart never generates or templates a key itself: a key in Helm values or release secrets would end up
  in places nobody backs up deliberately.
- **Config:** `publicUrl` is required (rendering fails without it); `trustProxy` defaults to one hop for an
  ingress controller; anything else through `env` / `envFrom` (SMTP, OIDC, backups); Postgres via a Secret
  holding `HIRZ_DB_URL`.
- **Hardening, as in compose:** non-root 65532, read-only root filesystem, a memory `emptyDir` for `/tmp`,
  all capabilities dropped, no privilege escalation, `RuntimeDefault` seccomp, no service-account token.
- **Probes:** `/api/v1/health` for readiness and liveness.
- **Optional:** Ingress with TLS; a NetworkPolicy that limits ingress to the ingress controller's namespace
  (egress stays open, because the providers a user turns on need the internet).
- **Image:** none is published yet, so `image.repository` defaults to `hirz` and the docs say to build and
  push one. When a registry image exists, only the default changes.

**Checks:** `helm lint` and `kubeconform -strict` over rendered manifests, in the docs and as a CI job. Not yet
installed on a live cluster (no cluster available when it was written).

## Consequences

- No horizontal scaling. Fine for a personal or family tool; MSP mode (Phase 4) may revisit it.
- The agent (`hirz-agent`) isn't part of the chart: it needs host networking on the home LAN, not a pod.

## Alternatives considered

- **StatefulSet:** gives stable names and volume templates for several replicas, which Hirz can't use.
- **Bundling PostgreSQL (Bitnami subchart):** a large dependency for something SQLite does well here.
- **Generating the master key in a pre-install hook:** see above; the key belongs where the operator
  chooses to keep it.
