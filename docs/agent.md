# Hirz agent (home network)

The agent is a small Go program that runs on an always-on computer **inside** your home network (a
Raspberry Pi, a NAS, a home server). It finds devices and open ports on the address ranges you
registered in Hirz and reports them to your Hirz server. The server never reaches into your LAN. See
ADR 0024 for the design.

## What it does and doesn't do

- It scans **only** the private ranges an admin registered **and consented to** on the Network page
  (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7; at most 4,096 addresses per range).
- Its instructions are **signed** by your server. The agent checks the signature, the expiry and the
  ranges again before scanning, so a tampered or replayed config can't widen the scan.
- Discovery uses normal TCP connections (no raw sockets, no root, no capabilities): a short probe of a
  few common ports, then the top 100 TCP ports on hosts that answered. On Linux it also reads the ARP
  cache for MAC addresses, and it asks your DNS for hostnames.
- It also listens for 3 seconds to mDNS (`224.0.0.251:5353`) and SSDP (`239.255.255.250:1900`) replies,
  for `.local` names and UPnP devices. Replies from addresses outside the registered ranges are ignored.
- If your router (the default gateway, inside the ranges) answers UPnP, the agent reads its model and
  **lists** its UPnP port forwards. It never adds, changes or removes a forward. It also reports the DNS
  servers from `/etc/resolv.conf`.
- If `nmcli` is available (NetworkManager, usually only when running the binary directly), it reports
  the name and security type of the Wi-Fi the computer is connected to, without rescanning. You can
  also set Wi-Fi encryption, WPS and "guest network" by hand on the Network page; your answers win.
- Device vendor names come from Wireshark's `manuf` file, which your server downloads weekly. This is
  off by default; an administrator turns it on under Settings → Providers. Randomised (private) MAC
  addresses have no vendor.
- It never logs in to anything and never sends traffic outside the registered ranges except to your
  Hirz server.

## 1. Register the network

Network → **Add your home network** → name and range (e.g. `192.168.1.0/24`) → **Allow scanning**.
Then **Add agent** and copy the one-time enrolment code (valid 30 minutes).

## 2a. Run with Docker (recommended)

The image is signed and pinned by digest; verify it as in
[SECURITY.md](../SECURITY.md#verifying-release-images) (use `hirz-agent` in place of `hirz`).

```yaml
# compose.agent.yml — host networking so the agent sees your LAN
services:
  hirz-agent:
    image: ghcr.io/mohammed-w-mosabeh/hirz-agent:0.1.0@sha256:8e38236830df2eff9a188ed6d8a873c8accf22ed5bf8936834ba7599a900adfe
    # or build it yourself from a checkout of the repository:
    # build: ./agent
    network_mode: host
    restart: unless-stopped
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    volumes:
      - hirz-agent:/var/lib/hirz-agent
volumes:
  hirz-agent:
```

Enrol once (mount the code file read-only, then delete it):

```bash
echo 'hirz_agt_enroll_…' > code.txt
docker compose -f compose.agent.yml run --rm -v "$PWD/code.txt:/code.txt:ro" hirz-agent \
  enroll --server https://hirz.example.home --code-file /code.txt
rm code.txt
docker compose -f compose.agent.yml up -d
```

## 2b. Run the binary with systemd

```bash
cd agent && CGO_ENABLED=0 go build -trimpath -o hirz-agent ./cmd/hirz-agent
sudo install -m 0755 hirz-agent /usr/local/bin/
sudo useradd --system --home /var/lib/hirz-agent --create-home hirz-agent
sudo -u hirz-agent HIRZ_AGENT_STATE=/var/lib/hirz-agent/agent.json \
  hirz-agent enroll --server https://hirz.example.home --code-file ./code.txt && rm code.txt
```

`/etc/systemd/system/hirz-agent.service`:

```ini
[Unit]
Description=Hirz home network agent
After=network-online.target
Wants=network-online.target

[Service]
User=hirz-agent
Environment=HIRZ_AGENT_STATE=/var/lib/hirz-agent/agent.json
ExecStart=/usr/local/bin/hirz-agent run
Restart=on-failure
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=/var/lib/hirz-agent
CapabilityBoundingSet=
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now hirz-agent
```

## Commands

- `hirz-agent enroll --server URL --code-file FILE [--allow-http]` — plain `http://` is refused
  unless `--allow-http` (only on a LAN you trust; the config signature still protects the targets).
- `hirz-agent run` — scan every hour (the server sets the interval); retries after 5 minutes on
  errors; stops if the server revokes it.
- `hirz-agent run --once` / `--dry-run` — one scan; `--dry-run` prints the report instead of sending it.
- `hirz-agent outside --server URL --code-file FILE [--yes]` — the check from outside (below).
- `hirz-agent version`.

The state file (`$HIRZ_AGENT_STATE`, default `~/.config/hirz-agent/agent.json`, mode `0600`) holds the
agent token and the server's signing key. Revoke the agent on the Network page if the computer is lost.

## Check from outside

Which ports on your home's public address answer from the internet? This can't be tested from inside
your home: the router answers its own address differently from the inside. Hirz learns the address from
the router (UPnP) or from the address the agent connects from. A network manager must confirm it on the
Network page before any check runs. Hirz never tests an address that someone typed in.

- **From another computer (always available).** On the Network page choose "Get a code to check from
  another computer". On a computer **outside** your home network, for example a laptop on mobile data,
  save the code to a file and run `hirz-agent outside --server URL --code-file FILE`.
  - The code works once, for 30 minutes.
  - The agent refuses anything but one public IPv4 address and ports from its own built-in list, so it
    shows you the address and asks before testing.
  - If the result arrives from your home address itself, Hirz rejects it, because it would be wrong.
- **From the Hirz server.** If your server runs outside your home (for example on a VPS), an
  administrator can turn on "Hirz — check from outside" under Privacy & providers. The server then
  tests the confirmed address weekly, or when you press "Check now".
  - It refuses when it's inside the home: the agent then reaches it from a private address.
  - It also refuses when the address it sees differs from the router's (for example a VPN on the
    agent's computer).

Open ports become findings. A risky service (Telnet, SMB, RDP…) is the most severe. An admin-type port
(22, 23, 80, 443, 7547, 8080, 8443) that no UPnP forward explains points to the router's own remote
management.

## Alerts

- **New device**: after the first scan (the baseline), any new device on the network notifies everyone
  who can see the network. The alert names only the network.
- **Agent offline**: no report for 24 hours notifies once until the agent reports again.
