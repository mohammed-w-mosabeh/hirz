# TrueNAS SCALE

TrueNAS SCALE 24.10 ("Electric Eel") and newer run apps on Docker, and can install a custom app straight
from a compose file. (TrueNAS CORE has no Docker; use a VM there.)

## 1. Create a dataset for the data

**Datasets** → select your pool → **Add Dataset**, for example `apps/hirz`. Then, from **System → Shell**,
give it to the container's non-root user:

```sh
chown -R 65532:65532 /mnt/<pool>/apps/hirz
```

(Alternatively, set the dataset's ACL to give UID/GID 65532 full control.)

## 2. Install as a custom app

**Apps** → **Discover Apps** → the **⋮** menu → **Install via YAML**. Name it `hirz` and paste:

```yaml
services:
  hirz:
    image: ghcr.io/mohammed-w-mosabeh/hirz:0.1.0@sha256:51fa8b7ce83b5da6cb3ac4fbffd4287013bdc3e07afa5baef929eefa6de800b7
    restart: unless-stopped
    environment:
      HIRZ_PUBLIC_URL: http://truenas.local:30080 # how you'll open it
    ports:
      - '30080:8080'
    volumes:
      - /mnt/<pool>/apps/hirz:/data
    read_only: true
    tmpfs: [/tmp]
    security_opt: ['no-new-privileges:true']
    cap_drop: [ALL]
```

Port 30080 avoids clashing with the TrueNAS web UI. Use any free port, and keep `HIRZ_PUBLIC_URL` in
step.

**Save**. When the app shows _Running_, open its logs (**Apps → hirz → Workloads → logs**), copy the
`First-run setup code`, and open the URL.

## Notes

- **Snapshots:** a periodic snapshot task on `apps/hirz` gives you point-in-time copies. Hirz's own
  encrypted backups land in `/mnt/<pool>/apps/hirz/backups` if you set `HIRZ_BACKUP_PASSPHRASE_FILE`.
  The **master key** is in neither: keep it in your password manager.
- **HTTPS / passkeys:** put Hirz behind a reverse proxy (see [reverse-proxy.md](reverse-proxy.md)).
  Nginx Proxy Manager and Traefik are both in the TrueNAS app catalogue.
- **Updates:** Apps → hirz → **Update** when a new image is available, or edit the YAML to pin a newer
  tag.
- **The UI changed?** The menu names above match TrueNAS SCALE 24.10/25.04. If yours differ, look for
  "custom app" + "YAML". Everything Hirz needs is in the compose file.
