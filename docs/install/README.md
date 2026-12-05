# Installing Hirz

Hirz is one container (`hirz`) with one data volume (`/data`). The optional home-network agent
(`hirz-agent`) runs separately on a machine in your LAN ([docs/agent.md](../agent.md)).

| Platform                                     | Guide                                                    |
| -------------------------------------------- | -------------------------------------------------------- |
| Any Linux host with Docker                   | [Quick start in the README](../../README.md#quick-start) |
| Raspberry Pi (64-bit)                        | [raspberry-pi.md](raspberry-pi.md)                       |
| Unraid                                       | [unraid.md](unraid.md)                                   |
| Proxmox VE (LXC container)                   | [proxmox-lxc.md](proxmox-lxc.md)                         |
| TrueNAS SCALE                                | [truenas.md](truenas.md)                                 |
| Kubernetes (Helm)                            | [../kubernetes.md](../kubernetes.md)                     |
| Behind Caddy, Traefik or Nginx Proxy Manager | [reverse-proxy.md](reverse-proxy.md)                     |

## Facts every guide relies on

- **Image:** `ghcr.io/mohammed-w-mosabeh/hirz`, built for `linux/amd64` and `linux/arm64`, signed,
  with an SBOM and build provenance ([SECURITY.md](../../SECURITY.md#verifying-release-images)). The
  guides pin it by digest (see [Published images](#published-images)), so what you run is exactly what
  was signed. Prefer building it yourself? See [Build from source](#build-from-source).
- **User:** the container runs as UID/GID **65532** (distroless `nonroot`), with a read-only root
  filesystem and no capabilities. A host directory bind-mounted at `/data` must be writable by 65532:
  `sudo chown -R 65532:65532 /path/to/hirz-data`. Named Docker volumes need nothing.
- **Port:** 8080 inside the container. Health check: `GET /api/v1/health`.
- **Required setting:** `HIRZ_PUBLIC_URL`, the exact origin people open (`https://hirz.example.com` or
  `http://192.168.1.20:8080`). Passkeys are bound to this origin.
- **HTTPS for passkeys:** browsers only allow passkeys on `https://` or `http://localhost`. On a plain
  HTTP LAN address, sign in with a password plus an authenticator app, or put Hirz behind a reverse
  proxy with TLS ([reverse-proxy.md](reverse-proxy.md)).
- **First run:** the logs print a one-time **setup code** (`docker logs hirz 2>&1 | grep -i "setup code"`).
  Open `HIRZ_PUBLIC_URL`, enter the code, create the admin, and **save the master key** the wizard shows.
- **Master key:** generated into `/data/master.key` unless you provide `HIRZ_MASTER_KEY_FILE`. Back it up
  somewhere other than the server. Backups don't contain it, and without it encrypted data is lost.
- **Resources:** a household instance on SQLite is light; 512 MB of RAM and any 64-bit CPU are a
  comfortable floor. Put `/data` on an SSD rather than an SD card if you can.

All configuration variables are listed in the [README](../../README.md#configuration).

## Published images

| Release | Image                                                                                                                 |
| ------- | --------------------------------------------------------------------------------------------------------------------- |
| 0.1.0   | `ghcr.io/mohammed-w-mosabeh/hirz:0.1.0@sha256:51fa8b7ce83b5da6cb3ac4fbffd4287013bdc3e07afa5baef929eefa6de800b7`       |
| 0.1.0   | `ghcr.io/mohammed-w-mosabeh/hirz-agent:0.1.0@sha256:8e38236830df2eff9a188ed6d8a873c8accf22ed5bf8936834ba7599a900adfe` |

The digest is the multi-arch index: Docker picks `amd64` or `arm64` for you. The tag in front of `@` is
only for people reading the file; Docker uses the digest. Each release's notes list its digests too.
Verify before you run it:

```sh
cosign verify ghcr.io/mohammed-w-mosabeh/hirz:0.1.0@sha256:51fa8b7ce83b5da6cb3ac4fbffd4287013bdc3e07afa5baef929eefa6de800b7 \
  --certificate-identity https://github.com/mohammed-w-mosabeh/hirz/.github/workflows/release.yml@refs/tags/v0.1.0 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://ghcr.io/mohammed-w-mosabeh/hirz:0.1.0@sha256:51fa8b7ce83b5da6cb3ac4fbffd4287013bdc3e07afa5baef929eefa6de800b7 --repo mohammed-w-mosabeh/hirz
```

Tags `X.Y.Z`, `X.Y`, `X` and `latest` also exist if you'd rather follow a moving tag than a digest.

## Build from source

```sh
git clone https://github.com/mohammed-w-mosabeh/hirz && cd hirz
git checkout v0.1.0
docker compose up -d --build
```

The repository's `docker-compose.yml` builds the image locally (`hirz:local`). In the compose files
below, replace the `image:` line with `build: https://github.com/mohammed-w-mosabeh/hirz.git#v0.1.0` to
do the same without a checkout. On a Raspberry Pi the build takes 15–30 minutes.

## A minimal compose file

Every guide below uses this file, or the platform's UI equivalent of it:

```yaml
# compose.yml
services:
  hirz:
    image: ghcr.io/mohammed-w-mosabeh/hirz:0.1.0@sha256:51fa8b7ce83b5da6cb3ac4fbffd4287013bdc3e07afa5baef929eefa6de800b7
    container_name: hirz
    restart: unless-stopped
    environment:
      HIRZ_PUBLIC_URL: http://192.168.1.20:8080 # change to your address or https domain
    ports:
      - '8080:8080'
    volumes:
      - hirz-data:/data
    read_only: true
    tmpfs: [/tmp]
    security_opt: ['no-new-privileges:true']
    cap_drop: [ALL]
volumes:
  hirz-data:
```

## Updating

With a digest pin, an update is an edit: put the new release's image reference (from its release notes
or [Published images](#published-images)) in your compose file, then:

```sh
docker compose pull && docker compose up -d
```

On a moving tag such as `latest`, the same two commands are all you need.

Database migrations run at start. On SQLite, Hirz first copies the database to
`/data/backups/pre-migrate-<time>.sqlite`. On Postgres, take a `pg_dump` before you upgrade. Read [CHANGELOG.md](../../CHANGELOG.md) before jumping a major version.
