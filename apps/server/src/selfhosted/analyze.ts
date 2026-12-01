import { IMAGE_OLD_DAYS, type ServiceContainer, type ServiceIssue, type ServicePort } from '@hirz/shared';

/**
 * Self-hosted services check, pure part (ADR 0031): Docker API answers → containers with issues.
 * Only the fields named here are read; environment variables, commands and labels are never kept.
 */

export interface DockerListItem {
  Id?: unknown;
  Names?: unknown;
  Image?: unknown;
  ImageID?: unknown;
  State?: unknown;
  Ports?: unknown;
}

export interface DockerInspect {
  HostConfig?: { Privileged?: unknown; NetworkMode?: unknown };
  Mounts?: unknown;
}

export interface DockerImage {
  Id?: unknown;
  Created?: unknown;
}

const DAY = 86_400_000;

/** Infrastructure admin UIs: published to every interface they're an open door. */
const ADMIN: [RegExp, string][] = [
  [/(^|\/)portainer(-ce|-ee)?$/, 'portainer'],
  [/(^|\/)adminer$/, 'adminer'],
  [/(^|\/)phpmyadmin$/, 'phpmyadmin'],
  [/(^|\/)pgadmin4$/, 'pgadmin'],
  [/(^|\/)mongo-express$/, 'mongo-express'],
  [/(^|\/)redis-commander$/, 'redis-commander'],
  [/(^|\/)dozzle$/, 'dozzle'],
  [/(^|\/)yacht$/, 'yacht'],
  [/(^|\/)webmin$/, 'webmin'],
];
/** Databases and brokers: they shouldn't be reachable from outside the host at all. */
const DB: [RegExp, string][] = [
  [/(^|\/)(postgres(ql)?|postgis)$/, 'postgres'],
  [/(^|\/)(mysql|mysql-server)$/, 'mysql'],
  [/(^|\/)mariadb$/, 'mariadb'],
  [/(^|\/)mongo(db)?$/, 'mongodb'],
  [/(^|\/)(redis|redis-stack|valkey)$/, 'redis'],
  [/(^|\/)memcached$/, 'memcached'],
  [/(^|\/)(elasticsearch|opensearch)$/, 'elasticsearch'],
  [/(^|\/)couchdb$/, 'couchdb'],
  [/(^|\/)influxdb$/, 'influxdb'],
  [/(^|\/)rabbitmq$/, 'rabbitmq'],
  [/(^|\/)clickhouse(-server)?$/, 'clickhouse'],
];
/** Socket proxies need the socket; the Hirz agent needs host networking. */
const SOCKET_PROXY = /(^|\/)(docker-socket-proxy|socket-proxy)$/;
const HIRZ_AGENT = /(^|\/)hirz-agent$/;
const TRAEFIK = /(^|\/)traefik$/;

/** "ghcr.io/org/name:tag@sha256:…" → "org/name". */
export function imageRepo(image: string): string {
  let s = image.split('@')[0]!;
  const lastSlash = s.lastIndexOf('/');
  const colon = s.lastIndexOf(':');
  if (colon > lastSlash) s = s.slice(0, colon);
  const parts = s.split('/');
  if (parts.length > 1 && (parts[0]!.includes('.') || parts[0]!.includes(':') || parts[0] === 'localhost'))
    parts.shift();
  if (parts[0] === 'library') parts.shift();
  return parts.join('/').toLowerCase();
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const allInterfaces = (ip: string) => ip === '' || ip === '0.0.0.0' || ip === '::';

function ports(raw: unknown): ServicePort[] {
  if (!Array.isArray(raw)) return [];
  const out: ServicePort[] = [];
  for (const p of raw as Record<string, unknown>[]) {
    if (typeof p?.PublicPort !== 'number' || typeof p.PrivatePort !== 'number') continue;
    const proto = p.Type === 'udp' || p.Type === 'sctp' ? p.Type : 'tcp';
    out.push({ ip: str(p.IP), hostPort: p.PublicPort, containerPort: p.PrivatePort, proto });
  }
  // Docker lists IPv4 and IPv6 bindings separately; keep one per host port.
  const seen = new Set<string>();
  return out.filter((p) => {
    const k = `${allInterfaces(p.ip) ? '*' : p.ip}:${p.hostPort}/${p.proto}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function mountsSocket(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false;
  return (raw as Record<string, unknown>[]).some((m) => /(^|\/)docker\.sock$/.test(str(m?.Source)));
}

export function analyzeContainer(
  item: DockerListItem,
  inspect: DockerInspect | undefined,
  imageCreated: Map<string, number>,
  now: number,
): ServiceContainer | null {
  const names = Array.isArray(item.Names) ? (item.Names as unknown[]).map(str).filter(Boolean) : [];
  const name = (names[0] ?? str(item.Id).slice(0, 12)).replace(/^\//, '').slice(0, 128);
  if (!name) return null;
  const image = str(item.Image).slice(0, 256);
  const repo = imageRepo(image);
  const published = ports(item.Ports);
  const exposed = published.filter((p) => allInterfaces(p.ip));
  const admin = ADMIN.find(([re]) => re.test(repo))?.[1] ?? null;
  const db = DB.find(([re]) => re.test(repo))?.[1] ?? null;
  const traefikDashboard = TRAEFIK.test(repo) && exposed.some((p) => p.containerPort === 8080);
  const privileged = inspect?.HostConfig?.Privileged === true;
  const hostNetwork = inspect?.HostConfig?.NetworkMode === 'host';
  const dockerSocket = mountsSocket(inspect?.Mounts);
  const created = imageCreated.get(str(item.ImageID)) ?? null;

  const issues: ServiceIssue[] = [];
  if ((admin && exposed.length) || traefikDashboard) issues.push('admin_exposed');
  if (db && exposed.length) issues.push('db_exposed');
  if (dockerSocket && !SOCKET_PROXY.test(repo)) issues.push('docker_socket');
  if (privileged) issues.push('privileged');
  if (hostNetwork && !HIRZ_AGENT.test(repo)) issues.push('host_network');
  if (created !== null && now - created > IMAGE_OLD_DAYS * DAY) issues.push('image_old');

  return {
    name,
    image,
    imageCreatedAt: created,
    state: str(item.State) || 'unknown',
    ports: published,
    privileged,
    dockerSocket,
    hostNetwork,
    product: admin ?? db ?? (TRAEFIK.test(repo) ? 'traefik' : null),
    issues,
  };
}

/** Image id → build time (ms). */
export function imageTimes(images: unknown): Map<string, number> {
  const m = new Map<string, number>();
  if (!Array.isArray(images)) return m;
  for (const i of images as DockerImage[])
    if (typeof i?.Id === 'string' && typeof i.Created === 'number') m.set(i.Id, i.Created * 1000);
  return m;
}
