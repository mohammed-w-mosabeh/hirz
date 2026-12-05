# Behind a reverse proxy (Caddy, Traefik, Nginx Proxy Manager)

A reverse proxy gives Hirz HTTPS, which passkeys need, and a proper domain name. Whichever proxy you use,
the same three rules apply:

1. **`HIRZ_PUBLIC_URL` is the https URL people open**, for example `https://hirz.example.com`. Passkeys
   are bound to this origin. Changing it later means re-registering passkeys.
2. **`HIRZ_TRUST_PROXY`** tells Hirz to believe the proxy's `X-Forwarded-For` / `X-Forwarded-Proto`
   headers, which login rate limiting and the audit log depend on. Set it to the proxy's address or
   network as a CIDR (for example `172.18.0.0/16` for a Docker network). Use `true` **only** when nothing
   but the proxy can reach Hirz, that is with no published port. Never trust forwarded headers from the
   whole LAN.
3. **Don't publish Hirz's port** when the proxy runs on the same Docker network: then the proxy is the
   only way in. Otherwise bind it to `127.0.0.1`.

Hirz sends its own security headers (strict CSP with Trusted Types, HSTS on https, `X-Frame-Options`,
`Referrer-Policy`). Don't override or strip them in the proxy. Hirz doesn't use WebSockets, and request
bodies are small (256 KB limit), so no special proxy tuning is needed.

## Caddy

**New install:** the repository ships a ready-made file with automatic Let's Encrypt certificates:

```sh
HIRZ_DOMAIN=hirz.example.com docker compose -f docker/compose.caddy.yml up -d
```

**Existing Caddy** on the same Docker network as Hirz:

```caddyfile
hirz.example.com {
	reverse_proxy hirz:8080
}
```

with `HIRZ_PUBLIC_URL=https://hirz.example.com` and `HIRZ_TRUST_PROXY` set to that network's CIDR
(`docker network inspect <net> -f '{{(index .IPAM.Config 0).Subnet}}'`).

For a LAN-only name without a public DNS record, use Caddy's internal CA (`tls internal`) and install its
root certificate on your devices, or use a DNS-challenge certificate for a real domain.

## Traefik (v3, Docker labels)

```yaml
services:
  hirz:
    image: ghcr.io/mohammed-w-mosabeh/hirz:0.1.0@sha256:51fa8b7ce83b5da6cb3ac4fbffd4287013bdc3e07afa5baef929eefa6de800b7
    restart: unless-stopped
    environment:
      HIRZ_PUBLIC_URL: https://hirz.example.com
      HIRZ_TRUST_PROXY: 172.18.0.0/16 # the "proxy" network's subnet
    volumes: ['hirz-data:/data']
    networks: [proxy]
    read_only: true
    tmpfs: [/tmp]
    security_opt: ['no-new-privileges:true']
    cap_drop: [ALL]
    labels:
      - traefik.enable=true
      - traefik.http.routers.hirz.rule=Host(`hirz.example.com`)
      - traefik.http.routers.hirz.entrypoints=websecure
      - traefik.http.routers.hirz.tls.certresolver=letsencrypt # your resolver's name
      - traefik.http.services.hirz.loadbalancer.server.port=8080
networks:
  proxy:
    external: true
volumes:
  hirz-data:
```

There's no `ports:` section: Traefik reaches Hirz over the `proxy` network. If you apply a
"secure headers" middleware globally, exclude Hirz from it or make sure it doesn't replace the
`Content-Security-Policy` header.

## Nginx Proxy Manager

1. Put Hirz and NPM on the same Docker network, and don't publish Hirz's port.
2. **Hosts → Proxy Hosts → Add Proxy Host**:
   - Domain Names: `hirz.example.com`
   - Scheme `http`, Forward Hostname `hirz`, Forward Port `8080`
   - **Block Common Exploits:** on. **Websockets Support:** not needed.
3. **SSL** tab: request a Let's Encrypt certificate, turn on **Force SSL** and **HTTP/2**. Leave HSTS off
   in NPM: Hirz sends its own.
4. Set `HIRZ_PUBLIC_URL=https://hirz.example.com` and `HIRZ_TRUST_PROXY` to the shared network's CIDR,
   then recreate the Hirz container.

Don't add custom `add_header Content-Security-Policy …` lines in the **Advanced** tab. They would
weaken or break Hirz's own policy.

## Checking it

```sh
curl -sI https://hirz.example.com/api/v1/health      # 200, with strict-transport-security
```

Then sign in from another device and look at **Admin → Audit log**: the sign-in should show that
device's real IP, not the proxy's. If it shows the proxy's address, `HIRZ_TRUST_PROXY` doesn't match the
proxy's network.

## Exposing Hirz to the internet

You don't need to. Hirz works fine reachable only on your LAN or over a VPN (WireGuard, Tailscale), and
that is the safer default. If you do expose it, keep it updated and use passkeys. A forward-auth layer
(Authelia, Authentik) in front of the whole site blocks the CLI, the agent and API tokens, which don't
go through a browser. Use Hirz's own OIDC sign-in instead ([docs/oidc.md](../oidc.md)).
