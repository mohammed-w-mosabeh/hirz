# FAQ

## General

**What is Hirz?**
A self-hosted security-posture tracker for you and your household. It audits passwords (without seeing
them), breach exposure, accounts and 2FA, your home network, domains and self-hosted services. It turns
the results into a score and a weekly plan of what to fix next.

**Is Hirz a password manager?**
No. It doesn't store or fill passwords. It reads an _export_ from your password manager, analyses it in
your browser, and keeps only derived facts. Keep using your password manager.

**What does "Hirz" mean?**
حِرز is Arabic for a safe, protected place, or an amulet that guards. The interface is fully available in
English and Arabic (right-to-left). Other languages: [translating.md](translating.md).

**How much does it cost?**
Hirz is free and open source (AGPL-3.0). Some optional providers cost money: HIBP email search needs a
paid key ([providers.md](providers.md)).

## Privacy and security

**Do my passwords get sent to the server?**
No. See [why-trust.md](why-trust.md) for exactly what is sent, and how to check it in your browser's
network tab.

**Does Hirz phone home or collect telemetry?**
No. With no providers enabled it makes no outbound connections at all. `HIRZ_UPDATE_CHECK` is reserved
and off.

**Where is my data?**
In the `/data` volume: a SQLite database (or Postgres if you configure one), the generated master key,
and backups. Personal fields are encrypted at rest.

**I lost the master key. Can I recover?**
No. That's the point of encrypting at rest. Without the master key the encrypted fields can't be read.
Restore `/data/master.key` from your backup, or start over. Keep a copy of it outside the server
(password manager, printed emergency kit).

**Should I expose Hirz to the internet?**
You don't have to. LAN-only or over a VPN (WireGuard, Tailscale) is the safer default. If you do expose
it, use HTTPS, passkeys, and keep it updated ([install/reverse-proxy.md](install/reverse-proxy.md)).

**How do I report a vulnerability?**
Privately, through GitHub's private vulnerability reporting. See [SECURITY.md](../SECURITY.md).

## Installing and running

**Which platforms are supported?**
Any 64-bit Linux host with Docker (amd64 or arm64): Raspberry Pi, Unraid, Proxmox, TrueNAS SCALE, a VPS,
Kubernetes. See [install/](install/README.md).

**Passkey sign-up fails or the option is missing.**
Browsers only allow passkeys on `https://` or `http://localhost`. On `http://192.168.x.x`, choose
**password + authenticator app**, or add HTTPS with a reverse proxy. Also check that `HIRZ_PUBLIC_URL`
matches the address in the browser exactly: scheme, host and port.

**The container exits with "Invalid Hirz configuration".**
The message names the variable. Most often `HIRZ_PUBLIC_URL` is missing or isn't an absolute
`http(s)://` URL.

**The container exits with a permission error on `/data`.**
It runs as UID 65532. `sudo chown -R 65532:65532 /path/to/data` on the host directory. Named volumes
don't need this.

**I've lost the setup code.**
It's printed again in the logs at every start until setup is complete:
`docker logs hirz 2>&1 | grep -i "setup code"`. To pin it for automation, set `HIRZ_SETUP_TOKEN`.

**"The master key does not match this database" at start.**
You're starting with a different master key than the one the database was created with, for example
after recreating the volume but keeping an old `HIRZ_MASTER_KEY`, or the other way round. Point Hirz at
the original key.

**Login rate limiting blocks everyone, or the audit log shows the proxy's IP.**
Set `HIRZ_TRUST_PROXY` to your reverse proxy's network (CIDR). See
[install/reverse-proxy.md](install/reverse-proxy.md).

**SQLite or Postgres?**
SQLite is the default and right for households: no extra container, and backups and restore tests are
built in. Use Postgres (`docker/compose.postgres.yml`) if you already run it and back it up, or for
large MSP setups. Postgres backups are your job (`pg_dump`).

**How do I back up and restore?**
See [README → Backups and restore](../README.md#backups-and-restore). You need **both** a backup and the
master key.

**How do I update?**
`docker compose pull && docker compose up -d`. Migrations run at start, and SQLite is copied first.

## Features

**Which password managers can I import from?**
Bitwarden, 1Password, KeePassXC, Chrome, Edge, Brave, Firefox, Apple Passwords and Proton Pass, plus any
CSV through the column mapper. Bitwarden, KeePassXC and 1Password can also sync on a schedule with the
`hirz` CLI ([cli.md](cli.md)).

**Which breach services are supported?**
HIBP (paid key) and XposedOrNot (free) for email addresses, and Pwned Passwords (free, k-anonymous) for
passwords. More can be added as plugins ([plugins.md](plugins.md)).

**Can my family use one instance?**
Yes. Household mode gives each member a private space, with shared accounts and a household score. The
admin can't see members' details ([adr/0019-household-mode.md](adr/0019-household-mode.md)).

**What does the home-network agent do, and is it required?**
It's optional. A small Go program on a machine in your LAN. It finds devices, open ports, UPnP and
router issues, and reports them to Hirz. Scanning starts only after you confirm consent for each
network ([agent.md](agent.md)).

**Is there a mobile app?**
The web app installs as a PWA and supports push notifications ([mobile.md](mobile.md)). There's no
native app.
