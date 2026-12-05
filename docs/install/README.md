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

- **Image:** `ghcr.io/mohammed-w-mosabeh/hirz`, built for `linux/amd64` and `linux/arm64`. Tags are
  `latest`, `X.Y.Z` and `X.Y` (pin `X.Y` if you prefer to update deliberately), and each image is signed (see [SECURITY.md](../../SECURITY.md#verifying-release-images)).
  Images are published from the first tagged release. Until then, build from source:
  `git clone https://github.com/mohammed-w-mosabeh/hirz && cd hirz && docker compose up -d --build`.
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

## A minimal compose file

Every guide below uses this file, or the platform's UI equivalent of it:

```yaml
# compose.yml
services:
  hirz:
    image: ghcr.io/mohammed-w-mosabeh/hirz:latest # or: build: https://github.com/mohammed-w-mosabeh/hirz.git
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

```sh
docker compose pull && docker compose up -d
```

Database migrations run at start. On SQLite, Hirz first copies the database to
`/data/backups/pre-migrate-<time>.sqlite`. On Postgres, take a `pg_dump` before you upgrade. Read [CHANGELOG.md](../../CHANGELOG.md) before jumping a major version.
