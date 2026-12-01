# 0024 — Home network: networks, the Hirz agent, LAN discovery

- **Status:** accepted
- **Date:** 2026-11-30

## Context

PLAN §2.6 (P2) and Phase 2 list the **Hirz Agent**, a Go binary or container with host networking. It
should:

- discover LAN devices (ARP, mDNS, SSDP), with vendor (OUI), hostname and open ports (top ~100 TCP);
- alert on new devices, and let users mark devices trusted or untrusted;
- check the router (UPnP, WPS, DNS, default-credential risk from a vendor/model list, no login attempts)
  and Wi-Fi security;
- show UPnP port mappings;
- alert when an agent goes offline.

Phase 2 is done when "a new LAN device … alerts".

Security rules in PLAN §5:

- Scans run only against CIDRs a household admin registered, behind a consent screen, and the agent
  refuses anything else.
- Each agent has its own token, hashed at rest.
- The server signs the agent's instructions.
- The agent enforces the registered CIDRs locally as well.
- The container adds only `NET_RAW` / `NET_ADMIN` if needed.

PLAN §9 sketches `networks`, `agents` and `net_devices`.

This ADR covers step **2.6a**: networks, enrolment, signed configuration, discovery by TCP sweep, the ARP
table and reverse DNS, port scans, new-device and offline alerts, and the Network page. Step **2.6b**
adds mDNS/SSDP, UPnP IGD port mappings, router and Wi-Fi checks, and OUI vendors after a licence
check. It amends this ADR.

## Decision

### Who owns a network

A network belongs to a **household** when its creator is in one, otherwise to the **user**
(`owner_type`, `owner_id`, as findings already do).

- **Managing it** (create, edit, consent, agents, trust marks, delete): the owning user, or that
  household's admins. Every change needs a recent re-auth.
- **Seeing it:** the owner, or any member of the household.

Network findings are derived per user from the networks they can see, so each member's score reflects
their home network.

### Networks and consent

`networks`: `id`, `owner_type`, `owner_id`, `name`, `cidrs` (JSON), `consent_at`, `consent_by`,
`created_at`.

CIDRs must be **private**: IPv4 10/8, 172.16/12, 192.168/16 or 100.64/10, or IPv6 fc00::/7. Each IPv4
prefix must be /20 or smaller (at most 4,096 addresses), with at most 4 CIDRs per network. Public
targets are refused. External exposure is a later, separate feature (PLAN §2.6 "check from outside").

A network does nothing until an admin **consents**. The consent text is shown in the UI and records who
consented and when. Editing the CIDRs clears consent.

### Agents and enrolment

`agents`: `id`, `owner_type`, `owner_id`, `name`, `network_id` (an agent scans one network),
`enroll_hash`, `enroll_expires_at`, `token_hash`, `version`, `platform`, `last_seen_at`,
`last_report_at`, `offline_notified_at`, `created_at`.

1. A manager creates an agent (re-auth) and receives a one-time **enrolment code**
   `hirz_agt_enroll_<32 bytes>`. It is shown once, expires after 30 minutes, and only its SHA-256 is
   stored.
2. `hirz-agent enroll --server URL --code-file FILE` sends it to `POST /api/agent/v1/enroll` (public,
   rate-limited, no Origin needed). The response holds the **agent token** `hirz_agt_<32 bytes>`
   (SHA-256 stored) and the server's **config-signing public key**.
3. The agent writes `{server, agentId, token, signingKey}` to its state file with mode `0600`.

**Agent auth.** A new route policy `agent`. These routes accept only `Authorization: Bearer
hirz_agt_…` and refuse sessions and CLI tokens. An agent token is refused on every other route. The
Origin check lets bearer `hirz_agt_` requests and the enrol route through without an Origin, as it does
for the CLI (ADR 0020). Revoking an agent deletes its token at once.

### Signed configuration

The server derives an Ed25519 key pair from the master key, `HKDF(master, "hirz-agent-sign-v1")` as the
seed, via libsodium.

`GET /api/agent/v1/config` returns `{ payload, sig }`.

- `payload` is a JSON string:
  `{ agentId, networkId, cidrs, ports, scanIntervalMinutes, issuedAt, expiresAt }`.
- The agent:
  - verifies `sig` with the key pinned at enrolment;
  - checks `agentId` and that `expiresAt` hasn't passed (it lasts 24 h);
  - re-checks every CIDR against the same private-range and size rules;
  - only then scans.
- Without consent the payload has no CIDRs and the agent idles.

A man-in-the-middle on a plain-HTTP LAN install, or a buggy proxy, therefore can't widen the scan.

### Discovery (no raw sockets)

The agent is Go 1.23+ with stdlib only: no libpcap, no `NET_RAW`. For each address in the CIDRs:

1. **TCP connect probes** to a few common ports with a short timeout. Any answer, including a refused
   connection, marks the host alive. On Linux the probe also fills the kernel ARP cache.
2. **ARP cache:** on Linux the agent reads `/proc/net/arp` for MACs. On other platforms it reports no
   MAC.
3. **Reverse DNS:** `net.LookupAddr`, capped at 200 characters.
4. **Port scan:** a fixed **top-100 TCP** list, chosen by the server and signed (above). Connect scan,
   500 ms timeout, at most 64 concurrent connections, and at most 256 hosts in flight.

`POST /api/agent/v1/report` sends `{ networkId, startedAt, finishedAt, devices: [{ ip, mac?, hostname?,
openPorts }] }`, at most 4,096 devices. The server **re-checks that every IP is inside the network's
CIDRs** and drops any that aren't.

### Devices

`net_devices`: `id`, `network_id` (cascade), `key_bidx`, `mac_enc`, `ip`, `hostname_enc`, `vendor`,
`open_ports` (JSON), `trusted` (`null` = not reviewed, `true`, `false`), `first_seen`, `last_seen`,
`last_ip_change`.

- Devices are matched by **MAC** if known, else by IP: `key_bidx = blindIndex(bidx, "net.device:<network
id>", mac|ip)`.
- The MAC and hostname are encrypted with the settings key, AAD per row. They identify a household's
  devices, but the network may be shared by a household, so they can't sit under one user's DEK.
- The IP is stored plain: it is a private LAN address, needed for display and for the server's CIDR
  check.

A device seen for the first time on a network that already has a baseline triggers a **`new_device`
notification** to every user who can see the network.

- The message says only "a new device joined <network name>", never the MAC or hostname.
- The first report from a network is the baseline and alerts nobody.
- Marking a device trusted or untrusted needs manager rights.

### Findings (network pillar)

| Kind                 | When                                                                                                                                                               | Severity |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| `net_device_unknown` | a device not yet reviewed (`trusted = null`) or marked untrusted and still present                                                                                 | 0.2      |
| `net_risky_port`     | a device has a risky service open: telnet 23, FTP 21, SMB 445, RDP 3389, VNC 5900, NetBIOS 139, MySQL/Postgres/Redis/Mongo (3306/5432/6379/27017), Docker API 2375 | 0.6      |
| `net_agent_offline`  | the network's agent hasn't reported for 24 h                                                                                                                       | 0.3      |

Subjects are `net_device` and `agent`. All three use tier `high`. Network pillar capacity is 3 per
consented network plus 1 per known device. A network with no reports yet gives no data, so it doesn't
change anyone's score.

### Offline alerts

The hourly `agent-offline` job looks for agents of consented networks silent for more than 24 hours. It
notifies the users who can see the network once per offline episode (`offline_notified_at`), and the
flag clears on the next report.

### Packaging

- `agent/` is its own Go module (`go.mod`, no third-party modules), with tests using `httptest` and
  coverage ≥ 70% (PLAN §14).
- `agent/Dockerfile` is a static `CGO_ENABLED=0` build on distroless `static:nonroot`. Run it with
  `network_mode: host`. It needs no capabilities.
- CI gets a Go job (vet, test, coverage).
- `docs/agent.md` covers install, the systemd unit and compose.

## Consequences

- Without raw sockets, hosts that drop every probed port and never answered ARP are missed. mDNS and
  SSDP in 2.6b widen discovery, and an ARP scan with `NET_RAW` can come later as an opt-in.
- MACs aren't known when the agent isn't on Linux, or the target is behind a router. Those devices are
  keyed by IP, so an IP change looks like a new device.
- The signing key is tied to the master key. Rotating the master key means re-enrolling agents.

## Alternatives considered

- **mTLS for agents:** stronger channel binding, but certificate issuance and rotation are a lot of
  machinery. The signed config plus a hashed bearer token meets the PLAN §5 bar, and mTLS stays possible.
- **gopacket / libpcap ARP scanning:** a C dependency and `NET_RAW`. Deferred.
- **Per-user networks only:** households share one LAN, so network ownership follows the household.

## Amendment (2.6b, 2026-11-30): vendors, mDNS/SSDP, gateway and UPnP

**OUI vendors.** The IEEE registry pages give download links for MA-L/MA-M/MA-S but **no reuse licence**,
and the CSV host refused an automated fetch (HTTP 418). Wireshark's `manuf` file, which is derived from
the same registry, has no licence statement in its header and asks to be fetched at most weekly. The
redistribution terms are unclear, so Hirz **does not bundle** vendor data (PLAN §18.6).

- A new provider `oui_manuf` (category `datasets`, host `www.wireshark.org`, no key, nothing personal
  sent, **terms not verified**, off by default) fetches `https://www.wireshark.org/download/automated/data/manuf`
  weekly into a new table `oui_prefixes (prefix, bits, vendor)`.
- Lines are parsed strictly: a 24/28/36-bit hex prefix and a vendor name of at most 120 characters.
  The whole table is replaced on each sync, and an empty or broken parse keeps the previous copy.
- The vendor is resolved **on read** by longest prefix match on the decrypted MAC. A MAC with the
  locally-administered bit set is shown as "private (randomised) address" with no vendor.

**Agent discovery (still stdlib only, no capabilities):**

- **mDNS:** one query for `_services._dns-sd._udp.local` and common service types to `224.0.0.251:5353`.
  For 3 s the agent collects A/AAAA answers. A responder inside the registered prefixes becomes a
  device, with its `.local` name as hostname if reverse DNS found none.
- **SSDP:** an `M-SEARCH` for `ssdp:all` to `239.255.255.250:1900`, collecting responses for 3 s. Each
  responder inside the prefixes becomes a device, keeping its `SERVER` header (≤ 120 characters).
- Multicast replies from addresses outside the prefixes are **ignored**. Nothing is ever sent to them.
- **Gateway:** the default route from `/proc/net/route` on Linux, kept only if it is inside the
  prefixes. **DNS servers:** the `nameserver` lines of `/etc/resolv.conf`, up to 4.
- **UPnP IGD:**
  - Taken from an SSDP response whose `ST`/`USN` names `InternetGatewayDevice`, and only if its
    `LOCATION` host is inside the prefixes. The agent fetches that description (at most 256 KiB, 3 s,
    no redirects).
  - From it the agent reads `manufacturer`, `modelName` and `friendlyName`, and the control URL of
    `WANIPConnection` / `WANPPPConnection`. It then calls `GetGenericPortMappingEntry` for indexes 0…63,
    stopping at the first SOAP fault.
  - It never adds, changes or deletes mappings.

The report gains an optional `router`:
`{ ip, upnp, manufacturer?, model?, name?, mappings: [{ protocol, externalPort, internalClient,
internalPort, description, enabled }] (≤ 64) }` plus `dnsServers` (≤ 4).

- The server keeps the latest router facts per network in `networks.router_enc`, under the settings key
  (AAD per network), because mapping descriptions can be personal.
- Mappings whose internal client is outside the network are dropped.

**Findings** (network pillar, tier high, subject `network`):

- `net_upnp_enabled` (0.3): the gateway answers UPnP IGD. Any device on the LAN can open ports to the
  internet.
- `net_upnp_mapping` (0.6): at least one enabled mapping forwards a port from the internet. Details: the
  count only.

The router adds 2 to the network pillar capacity.

## Amendment (2.6c, 2026-11-30): Wi-Fi, WPS, default-password risk, IoT placement

Wi-Fi security can't be read reliably from a container: it needs `nmcli` / `iw` and often root.

- The agent tries `nmcli -t -f ACTIVE,SSID,SECURITY dev wifi` (argument array, 3 s timeout) and reports
  `wifi: { ssid, security }` for the active connection when that works.
- The network also has **manual Wi-Fi settings** edited by a manager: `security` (wpa3 | wpa2 | wpa |
  wep | open | unknown), `wps` (yes | no | unknown), `guestNetwork` (yes | no | unknown). The manual
  values win, and the agent's value fills in only when the manual one is unknown.
- The SSID is stored encrypted.

**Router default-password risk.** `data/router-default-passwords.yml` is Hirz's own list of
manufacturers and models known to ship with a shared default admin password. It holds names only,
never credentials. If the UPnP manufacturer/model matches, the finding `net_router_default_password`
(0.5) appears until the checklist item `router_password` is done. No login is ever attempted.

**IoT on the main network.** `data/iot-vendors.yml` is Hirz's own list of vendor-name fragments (e.g.
Espressif, Tuya, Shelly). The finding `net_iot_main_network` (0.3) appears when such devices are on a
network whose `guestNetwork` isn't "yes".

**Wi-Fi findings:**

- `net_wifi_weak`: open or WEP 1.0, WPA 0.6.
- `net_wps_on`: 0.4.

The Wi-Fi settings add 2 to the network pillar capacity once security is known.

**As built (2026-12-01):**

- The agent runs `nmcli -t -f ACTIVE,SSID,SECURITY dev wifi list --rescan no`, so it never triggers a
  scan. It maps the security column to the enum: WPA3/SAE/OWE → wpa3, WPA2/802.1X → wpa2, WPA1 → wpa,
  WEP → wep, empty → open. No nmcli (the usual case in a container) means no `wifi` in the report.
- The agent's Wi-Fi is sealed in `networks.wifi_enc` (AAD per network). Like the router facts, it is
  cleared when the prefixes change.
- The manual settings are plain columns (`wifi_security`, `wifi_wps`, `wifi_guest`). They are set with
  `PUT /api/v1/networks/:id/wifi` by a manager. That route needs **no re-auth**: it only describes the
  user's own router, and changes no scan targets.
- `guestNetwork = yes` means **this registered network is a guest/IoT network**, so smart devices on it
  are expected.
- The default-password list is matched **by manufacturer only** (a substring of the UPnP
  `manufacturer`). Newer models of several listed brands ship unique passwords, so the finding is
  worded as a reminder ("did you change it?"). It clears when `router_password` is done or N/A.
- IoT matching needs vendor names, so it only works when the `oui_manuf` provider is on. Details hold
  the count only.
- Checklist auto-ticks (ADR 0015) from the same facts:
  - `wifi_encryption` ← `wifi_strong`: every network with known security uses WPA2/WPA3, and at least
    one is known.
  - `wps_upnp_off`: WPS is known to be off everywhere, and every router seen has UPnP off (at least one
    of each).
  - `guest_network`: some network is marked as a guest/IoT network.

## Amendment (2.6d, 2026-12-01): public address, double NAT, router settings

**Public address.** Hirz never asks a third-party "what is my IP" service. It uses two sources:

- **The agent's connection.** When an agent report arrives from a public IPv4 address (not private,
  CGNAT, loopback, link-local, documentation, benchmarking or multicast space), the server keeps it as
  the address it saw. It is sealed in `networks.public_enc` under the settings key, because an IP gives
  a rough location. A server on the same LAN sees a private address and records nothing. Behind a
  reverse proxy, this works only with `HIRZ_TRUST_PROXY` set correctly.
- **The router.** The agent also calls the IGD's read-only `GetExternalIPAddress`. The IGD client now
  refuses any SOAP action that doesn't start with `Get`. The result goes into the sealed router facts
  as `externalIp`.

How the two combine:

- `publicIp.ip` is the router's WAN address if that is public, otherwise the address the server saw.
- `doubleNat` is set when the router's WAN address isn't public. The router then sits behind the ISP's
  modem or carrier-grade NAT, and the page says so. It is information only, not a finding.
- IPv6 is not treated as "the home's address": every device has its own.
- Both values are cleared when the prefixes change.

**Router settings** are entered by a manager (`PUT /api/v1/networks/:id/router-settings`, no re-auth,
same reasoning as Wi-Fi): `remoteAdmin` and `autoUpdate` (yes | no | unknown), and
`firmwareUpdatedAt` (a date, or null, never in the future). They are stored as plain columns.

Findings (subject `network`):

- `net_router_remote_admin` (0.8): remote management is on.
- `net_router_firmware_old` (0.5): firmware updated more than 365 days ago and auto-update isn't
  "yes". An unknown date is not a finding.

Each known setting adds 1 to the network pillar capacity (remote admin; firmware status).

The checklist item `router_updates` auto-ticks when every router with a known status auto-updates, or
was updated within 6 months.

The "check from outside" port test (PLAN §2.6 external exposure) builds on `publicIp` and comes in
2.6e.

## Amendment (2.6e, 2026-12-01): check from outside

PLAN §2.6 asks for the home's exposure as seen from outside, "via the agent asking a user-configured
external vantage, or a manual 'check from outside' mode". Both exist. Neither can be pointed at an
arbitrary internet host.

**Target.** The only target is `publicIp.ip` from 2.6d, an address Hirz observed itself. A manager must
confirm that exact address first (`POST …/outside/consent {ip}`, re-auth). The confirmation is kept in
`networks.outside_enc` (sealed). If the address changes, it lapses.

**Manual mode (always available).**

- `POST …/outside/code` (manager, re-auth) returns a one-time code `hirz_out_<networkId>.<random>`.
  Only its SHA-256 is stored, it expires after 30 minutes, and it works once.
- `hirz-agent outside` runs on a computer outside the home. It sends the code **in the request body**
  to `/api/agent/v1/outside/task`, not as a bearer token. The origin check exempts these two endpoints
  because no cookie or ambient credential is involved.
- The agent refuses a task unless the target is one public IPv4 and every port is on its compiled-in
  `TopPorts`. A test keeps that list identical to `TOP_PORTS`.
- The agent shows the target and asks before probing (TCP connect, 16 at a time, 3 s timeout).
- The server drops a result posted from the target address itself (`409 inside_network`), because it
  means the computer was inside. It also drops ports that aren't on the list.

**Server mode (admin opt-in).**

- A new provider `outside_check` (category `network`, off by default) lets the server itself probe
  the target. The probe lives in the egress module (`Egress.tcpProbe`), behind the same gates as HTTP:
  the global switch, the provider setting, and a public-IPv4 check (ADR 0009 lint rule: no `node:net`
  elsewhere).
- It runs only when the target **equals the address the agent connected from**. That proves the server
  sits outside the home (on the LAN it sees a private address, so the result is `server_inside`) and
  that this household reaches the server from that address. A router WAN address that differs from it
  (a VPN on the agent's computer, say) is `mismatch`.
- Checks run weekly per eligible network, or on a manager's request at most hourly. Job payloads carry
  the network id only.

**Findings** (subject `network`; `factsAt` = check time, so a new result reopens a user-resolved one):

- `net_exposed_port`: severity 1.0 if a risky service is open, else 0.6. Details: count and port list.
- `net_router_admin_exposed` (0.8): one of 22/23/80/443/7547/8080/8443 is open with no enabled UPnP
  forward on that external port, so it most likely answers on the router itself.

A network with a result adds 2 to the network pillar capacity.

**Rejected:** a third-party port-check service, which would disclose the home address and cost money.
Letting users type a target, which would turn Hirz into a scanner of other people's hosts.
