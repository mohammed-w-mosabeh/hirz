# 0031 — Self-hosted services check through a read-only Docker socket proxy

- **Status:** accepted
- **Date:** 2026-12-01

## Context

PLAN §2.6 (P3): "Self-hosted services check: TLS, exposed admin panels, outdated images — Docker
inspection only through a read-only socket proxy (e.g. tecnativa/docker-socket-proxy with
containers/images read only)." Hirz usually runs on a home server next to other containers. The Docker
socket is root on the host, so Hirz must never hold it, and ADR 0009 says all outbound traffic goes
through the egress module, which refuses private addresses.

## Decision

**Operator-configured, off by default.** `HIRZ_DOCKER_PROXY_URL` (http/https) names the proxy, and a new
provider `docker_proxy` (category network, no hosts, no key) must be turned on in Privacy & providers.
Without the variable there is no Docker transport at all; with it but the provider off, nothing is sent.
The demo kill switch applies too.

**Inside the egress module.** `Egress.docker(path)` is the only way to reach the proxy. It's GET-only,
accepts only `/version`, `/containers/json`, `/containers/<id>/json` (id `[A-Za-z0-9][A-Za-z0-9_.-]*`)
and `/images/json` (checked before any request), doesn't follow redirects, times out after 10 s and
caps answers at 8 MB. It may reach a private address because the address is the operator's
configuration, not user input; nothing else in the egress module changes. Use is recorded like any
provider call.

**Least data.** From each container Hirz keeps the name, image, state, published ports, the privileged
flag, whether the network mode is `host`, whether a mount's source is `docker.sock`, and the image build
time. Environment variables, commands, labels and other mounts are never stored. The snapshot is one
JSON value in `app_meta` (`services.snapshot`); a failed scan records the error and keeps the last good
list.

**Checks** (running containers, at most 300):

- `admin_exposed` (0.8): a known infrastructure admin UI (Portainer, Adminer, phpMyAdmin, pgAdmin,
  mongo-express, Redis Commander, Dozzle, Yacht, Webmin) with any port published on all interfaces
  (`0.0.0.0`, `::` or empty), or Traefik with container port 8080 (its dashboard / insecure API) published.
- `db_exposed` (0.9): a known database or broker image published on all interfaces.
- `docker_socket` (0.7): a `docker.sock` mount, except socket-proxy images.
- `privileged` (0.5), `host_network` (0.2, except the Hirz agent, which needs it).
- `image_old` (0.3): the local image was built more than 180 days ago. Checking registries for newer
  tags would mean contacting Docker Hub and others for every image; age is a good-enough signal offline.

Products are recognised by image repository name (registry and tag stripped); it's a heuristic, and
unknown images are only checked for the generic issues.

**TLS** of public services is left to the Domains checks (ADR 0025), which already test certificates and
HSTS for the user's domains and subdomains; the docs point there.

**Findings** go to every instance admin (users.role = admin), in the Network pillar, tier high, subject
type `container` (the container name, stable across re-creation). Turning the provider off hides them.
Daily job `services.scan` plus `POST /api/v1/admin/services/scan` (rate-limited, audited);
`GET /api/v1/admin/services` shows status and containers. Both are `admin` policy.

**Deployment.** `docker/compose.services.yml` adds `tecnativa/docker-socket-proxy` with `CONTAINERS=1`,
`IMAGES=1`, `POST=0`, the socket mounted read-only, on an internal network with no published port. Tested
against a real proxy and Docker 29: the allowed reads work, and the proxy itself returns 403 for writes
and for `/info`.

## Consequences

- One more provider on the Privacy page and one optional environment variable.
- Household members never see host findings; only instance admins do.
- The image-name lists need maintenance as products change.

## Alternatives considered

- **Mounting the socket into Hirz:** gives Hirz root on the host; rejected by the PLAN.
- **Generic userHost provider for the proxy:** would let the URL be typed in the UI and open private
  addresses to user input; an environment variable keeps it in the operator's hands.
- **Registry lookups for "newer version available":** more precise, but many outbound calls revealing the
  installed software list to registries; maybe later as a separate, opt-in provider.
