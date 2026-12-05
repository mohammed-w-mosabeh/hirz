# Proxmox VE (LXC)

The simplest setup is Docker inside an **unprivileged** Debian LXC container. It costs little more than a
bare container, and Hirz updates stay a `docker compose pull`. (A small VM works the same way, if you
prefer a full kernel boundary.)

## 1. Create the container

In the Proxmox web UI: **Create CT**.

- Template: Debian 13 (or 12) standard
- **Unprivileged container:** yes
- Disk: 8 GB is plenty. CPU: 1–2 cores. Memory: 1024 MB, swap 512 MB.
- Network: a static IP (or a DHCP reservation), so `HIRZ_PUBLIC_URL` stays valid.

Before starting it, enable the features Docker needs: **Options → Features → nesting** and **keyctl**.
From the host shell:

```sh
pct set <CTID> --features nesting=1,keyctl=1
pct start <CTID>
```

## 2. Install Docker inside the container

```sh
pct enter <CTID>
apt update && apt install -y ca-certificates curl
curl -fsSL https://get.docker.com -o get-docker.sh
less get-docker.sh   # read before running
sh get-docker.sh
```

## 3. Run Hirz

```sh
mkdir -p /opt/hirz && cd /opt/hirz
cat > compose.yml <<'YAML'
services:
  hirz:
    image: ghcr.io/mohammed-w-mosabeh/hirz:0.1.0@sha256:51fa8b7ce83b5da6cb3ac4fbffd4287013bdc3e07afa5baef929eefa6de800b7
    container_name: hirz
    restart: unless-stopped
    environment:
      HIRZ_PUBLIC_URL: http://192.168.1.30:8080   # the container's IP
    ports: ['8080:8080']
    volumes: ['hirz-data:/data']
    read_only: true
    tmpfs: [/tmp]
    security_opt: ['no-new-privileges:true']
    cap_drop: [ALL]
volumes:
  hirz-data:
YAML
docker compose up -d
docker logs hirz 2>&1 | grep -i "setup code"
```

## Backups

- **Proxmox:** a scheduled `vzdump` backup of the CT (Datacenter → Backup) captures everything,
  including the Docker volume. Use _snapshot_ mode on storage that supports it.
- **Hirz:** set `HIRZ_BACKUP_PASSPHRASE_FILE` for daily encrypted, restore-tested backups
  ([README → Backups](../../README.md#backups-and-restore)).
- In both cases, keep the **master key** separately: it's not in Hirz's own backups.

## The agent

The agent needs to see your LAN. Inside an LXC with a bridged interface on the LAN that works with
`network_mode: host` ([docs/agent.md](../agent.md)). Discovery features that rely on multicast (mDNS,
SSDP) only see the segment the container's bridge is attached to.

## Troubleshooting

- `docker: Error response from daemon: … permission denied` or containers that won't start: check that
  `nesting=1,keyctl=1` are set, and restart the CT.
- AppArmor errors on Proxmox 8 or newer with an older template: use the current Debian template, or run
  Hirz in a VM.
