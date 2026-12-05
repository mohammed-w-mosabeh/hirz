# Raspberry Pi

Hirz runs on any Raspberry Pi with a **64-bit** OS: a Pi 3, 4, 5 or Zero 2 W running 64-bit Raspberry
Pi OS (Bookworm or newer) or another arm64 distribution. The image is built for `linux/arm64` only.
32-bit (armv7) systems aren't supported.

Check your OS first: `uname -m` must print `aarch64`.

## 1. Install Docker

```sh
curl -fsSL https://get.docker.com -o get-docker.sh
less get-docker.sh          # read it before running it
sudo sh get-docker.sh
sudo usermod -aG docker "$USER" && newgrp docker
```

## 2. Storage

SD cards wear out under a database that writes every day. If you can, boot from or mount an SSD over
USB and keep the data there:

```sh
sudo mkdir -p /srv/hirz/data
sudo chown -R 65532:65532 /srv/hirz/data   # the container's non-root user
```

## 3. Run

```yaml
# /srv/hirz/compose.yml
services:
  hirz:
    image: ghcr.io/mohammed-w-mosabeh/hirz:0.1.0@sha256:51fa8b7ce83b5da6cb3ac4fbffd4287013bdc3e07afa5baef929eefa6de800b7
    container_name: hirz
    restart: unless-stopped
    environment:
      HIRZ_PUBLIC_URL: http://raspberrypi.local:8080 # what you type in the browser
    ports: ['8080:8080']
    volumes: ['/srv/hirz/data:/data']
    read_only: true
    tmpfs: [/tmp]
    security_opt: ['no-new-privileges:true']
    cap_drop: [ALL]
```

```sh
cd /srv/hirz && docker compose up -d
docker logs hirz 2>&1 | grep -i "setup code"
```

Open `HIRZ_PUBLIC_URL` and follow the wizard. On plain HTTP, choose **password + authenticator app**:
passkeys need HTTPS ([reverse-proxy.md](reverse-proxy.md)).

The image is pinned by digest ([Published images](README.md#published-images)). To build it on the
Pi instead (slow: allow 15–30 minutes on a Pi 4):

```sh
git clone https://github.com/mohammed-w-mosabeh/hirz && cd hirz && git checkout v0.1.0
docker compose up -d --build
```

## The agent on the same Pi

A Pi makes a good always-on host for the home-network agent. It can share the machine with the server.
See [docs/agent.md](../agent.md). The agent needs `network_mode: host` to see your LAN.

## Tips

- **Back up the master key** the wizard shows you, and set `HIRZ_BACKUP_PASSPHRASE_FILE` for daily
  encrypted backups ([README → Backups](../../README.md#backups-and-restore)). Copy `/srv/hirz/data/backups`
  off the Pi regularly.
- To find the Pi's address from another machine: `ping raspberrypi.local`, or check your router.
