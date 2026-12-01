# Self-hosted services check

Hirz can look at the other containers on the server it runs on and point out common mistakes (ADR 0031).
It is **off by default** and needs two things from the operator:

1. A **read-only Docker socket proxy** next to Hirz, e.g. `tecnativa/docker-socket-proxy` with
   `CONTAINERS=1`, `IMAGES=1` and `POST=0` (other sections at their defaults, mostly denied). `docker/compose.services.yml` sets one up on
   an internal network with no published port.
2. `HIRZ_DOCKER_PROXY_URL` pointing at it (e.g. `http://docker-proxy:2375`), then **Docker
   (self-hosted services check)** turned on under Settings → Privacy & providers.

Hirz never mounts the Docker socket itself. Through the proxy it only sends `GET` requests to
`/version`, `/containers/json`, `/containers/<id>/json` and `/images/json`; any other path is refused
inside Hirz before a request is made, and redirects are not followed. From the container details it
reads only the name, image, state, published ports, the privileged flag, the network mode and the mount
sources. Environment variables, commands and labels are never kept.

## What it reports

Findings go to instance administrators, in the Network pillar:

| Finding               | When                                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin panel exposed   | Portainer, Adminer, phpMyAdmin, pgAdmin, mongo-express, Redis Commander, Dozzle, Yacht or Webmin published on all interfaces; Traefik with its dashboard port 8080 published |
| Database exposed      | PostgreSQL, MySQL/MariaDB, MongoDB, Redis/Valkey, Memcached, Elasticsearch/OpenSearch, CouchDB, InfluxDB, RabbitMQ or ClickHouse published on all interfaces                 |
| Docker socket mounted | any container mounting `docker.sock`, except socket proxies                                                                                                                  |
| Privileged            | `privileged: true`                                                                                                                                                           |
| Host network          | `network_mode: host`, except the Hirz agent                                                                                                                                  |
| Old image             | the image was built more than 180 days ago                                                                                                                                   |

"Published on all interfaces" means bound to `0.0.0.0` or `::`; ports bound to `127.0.0.1` or a specific
LAN address are listed but not flagged. Products are recognised by image name only.

The check runs daily and on **Check now** (Administration → Self-hosted services). If the proxy refuses
or can't be reached, the page says why and keeps the last good list.

TLS of your public services is checked through **Domains** (ADR 0025): add the domain and its subdomains
there.
