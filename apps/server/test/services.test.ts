import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { FindingList, ServicesStatus } from '@hirz/shared';
import { analyzeContainer, imageRepo, imageTimes } from '../src/selfhosted/analyze.ts';
import { dockerTransport } from '../src/egress/docker.ts';
import { addUser, completeSetup, makeHarness, type Harness } from './harness.ts';

/** Self-hosted services check (ADR 0031). Synthetic Docker API answers; no real Docker is touched. */

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);
const OLD = Math.floor((NOW - 400 * DAY) / 1000);
const NEW = Math.floor((NOW - 10 * DAY) / 1000);

const port = (PrivatePort: number, PublicPort: number, IP = '0.0.0.0') => ({
  IP,
  PrivatePort,
  PublicPort,
  Type: 'tcp',
});
const LIST = [
  {
    Id: 'aaa',
    Names: ['/db'],
    Image: 'postgres:16',
    ImageID: 'sha256:old',
    State: 'running',
    Ports: [port(5432, 5432), port(5432, 5432, '::')],
  },
  {
    Id: 'bbb',
    Names: ['/portainer'],
    Image: 'portainer/portainer-ce:latest',
    ImageID: 'sha256:new',
    State: 'running',
    Ports: [port(9443, 9443)],
  },
  {
    Id: 'ccc',
    Names: ['/proxy'],
    Image: 'ghcr.io/tecnativa/docker-socket-proxy:0.3',
    ImageID: 'sha256:new',
    State: 'running',
    Ports: [],
  },
  {
    Id: 'ddd',
    Names: ['/adminer'],
    Image: 'adminer',
    ImageID: 'sha256:new',
    State: 'running',
    Ports: [port(8080, 8081, '127.0.0.1')],
  },
  {
    Id: 'eee',
    Names: ['/agent'],
    Image: 'ghcr.io/mohammed-w-mosabeh/hirz-agent:1',
    ImageID: 'sha256:new',
    State: 'running',
    Ports: [],
  },
  {
    Id: 'fff',
    Names: ['/traefik'],
    Image: 'traefik:v3',
    ImageID: 'sha256:new',
    State: 'running',
    Ports: [port(80, 80), port(8080, 8080)],
  },
];
const INSPECT: Record<string, object> = {
  aaa: {
    HostConfig: { Privileged: false, NetworkMode: 'bridge' },
    Mounts: [],
    Config: { Env: ['POSTGRES_PASSWORD=hunter2'] },
  },
  bbb: {
    HostConfig: { Privileged: false },
    Mounts: [{ Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock' }],
  },
  ccc: { HostConfig: {}, Mounts: [{ Source: '/var/run/docker.sock' }] },
  ddd: { HostConfig: { Privileged: true }, Mounts: [] },
  eee: { HostConfig: { NetworkMode: 'host' }, Mounts: [] },
  fff: { HostConfig: { NetworkMode: 'host' }, Mounts: [] },
};
const IMAGES = [
  { Id: 'sha256:old', Created: OLD },
  { Id: 'sha256:new', Created: NEW },
];

describe('analysis (pure)', () => {
  const times = imageTimes(IMAGES);
  const run = (i: number) => analyzeContainer(LIST[i]!, INSPECT[LIST[i]!.Id] as never, times, NOW)!;
  it('flags exposed databases and admin UIs, the socket, privilege, host networking and old images', () => {
    expect(run(0)).toMatchObject({ name: 'db', product: 'postgres', issues: ['db_exposed', 'image_old'] });
    expect(run(0).ports).toHaveLength(1); // IPv4 + IPv6 binding of one port
    expect(run(1).issues).toEqual(['admin_exposed', 'docker_socket']);
    expect(run(2).issues).toEqual([]); // the socket proxy needs the socket
    expect(run(3).issues).toEqual(['privileged']); // adminer only on 127.0.0.1
    expect(run(4).issues).toEqual([]); // the Hirz agent needs host networking
    expect(run(5)).toMatchObject({ product: 'traefik', issues: ['admin_exposed', 'host_network'] });
    expect(JSON.stringify(run(0))).not.toContain('hunter2'); // env is never read
  });
  it('normalises image names', () => {
    expect(imageRepo('postgres:16')).toBe('postgres');
    expect(imageRepo('library/redis')).toBe('redis');
    expect(imageRepo('ghcr.io/org/app:1.2@sha256:abc')).toBe('org/app');
    expect(imageRepo('localhost:5000/team/db:dev')).toBe('team/db');
    expect(
      analyzeContainer(
        { Names: ['/g'], Image: 'postgis/postgis:18', Ports: [port(5432, 5432)] },
        undefined,
        times,
        NOW,
      )?.product,
    ).toBe('postgres');
  });
});

describe('docker transport', () => {
  let srv: Server | undefined;
  afterEach(() => srv?.close());
  it('GETs under the configured base path and refuses redirects', async () => {
    const seen: string[] = [];
    srv = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url === '/base/version') return res.end('{"Version":"27.0"}');
      res.writeHead(302, { location: 'http://elsewhere/' }).end();
    });
    await new Promise<void>((r) => srv!.listen(0, '127.0.0.1', r));
    const t = dockerTransport(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/base/`);
    expect((await t('/version')).body.toString()).toContain('27.0');
    await expect(t('/containers/json')).rejects.toMatchObject({ code: 'redirect' });
    expect(seen).toEqual(['GET /base/version', 'GET /base/containers/json']);
  });
});

describe('services API', () => {
  let h: Harness;
  afterEach(async () => h.close());

  const fake =
    (calls: string[], status = 200) =>
    async (path: string) => {
      calls.push(path);
      const m = /^\/containers\/(\w+)\/json$/.exec(path);
      const body =
        path === '/version'
          ? { Version: '27.3.1' }
          : path === '/containers/json'
            ? LIST
            : path === '/images/json'
              ? IMAGES
              : m
                ? INSPECT[m[1]!]
                : undefined;
      return body
        ? { status, body: Buffer.from(JSON.stringify(body)) }
        : { status: 404, body: Buffer.alloc(0) };
    };

  it('off until configured and enabled; admins see containers and findings, members see neither', async () => {
    const calls: string[] = [];
    h = await makeHarness({ HIRZ_DOCKER_PROXY_URL: 'http://docker-proxy:2375' }, { docker: fake(calls) });
    const { c } = await completeSetup(h);
    const status = async () => (await c.get('/api/v1/admin/services')).json() as ServicesStatus;
    expect(await status()).toMatchObject({ configured: true, enabled: false, containers: [] });
    expect((await c.post('/api/v1/admin/services/scan')).json().code).toBe('provider_disabled');
    expect(calls).toEqual([]);

    await h.ctx.providers.update('docker_proxy', { enabled: true }, 'test');
    const scanned = (await c.post('/api/v1/admin/services/scan')).json() as ServicesStatus;
    expect(scanned).toMatchObject({ enabled: true, error: null, dockerVersion: '27.3.1' });
    expect(scanned.containers.map((x) => x.name)).toEqual([
      'db',
      'portainer',
      'traefik',
      'adminer',
      'agent',
      'proxy',
    ]);
    // Only GETs of allowlisted read paths.
    expect(
      calls.every((p) => /^\/(version|containers\/json|images\/json|containers\/\w+\/json)$/.test(p)),
    ).toBe(true);
    expect(JSON.stringify(await h.ctx.meta.get('services.snapshot'))).not.toContain('hunter2');

    const kinds = async (cl = c) =>
      ((await cl.get('/api/v1/findings')).json() as FindingList).findings
        .filter((f) => f.status === 'open' && f.subject.type === 'container')
        .map((f) => `${f.kind}:${f.subject.id}`)
        .sort();
    expect(await kinds()).toEqual([
      'svc_admin_exposed:portainer',
      'svc_admin_exposed:traefik',
      'svc_db_exposed:db',
      'svc_docker_socket:portainer',
      'svc_host_network:traefik',
      'svc_image_old:db',
      'svc_privileged:adminer',
    ]);
    const f = ((await c.get('/api/v1/findings')).json() as FindingList).findings.find(
      (x) => x.kind === 'svc_db_exposed',
    )!;
    expect(f).toMatchObject({
      pillar: 'network',
      subject: { label: 'db' },
      details: { product: 'postgres', ports: '5432' },
    });

    const member = await addUser(h);
    expect((await member.c.get('/api/v1/admin/services')).statusCode).toBe(403);
    expect(await kinds(member.c)).toEqual([]);

    // Turning the provider off hides the findings again.
    await h.ctx.providers.update('docker_proxy', { enabled: false }, 'test');
    expect(await kinds()).toEqual([]);
  });

  it('a refusing proxy is reported, the last good list stays; not configured = no access at all', async () => {
    const calls: string[] = [];
    h = await makeHarness(
      { HIRZ_DOCKER_PROXY_URL: 'http://docker-proxy:2375' },
      { docker: fake(calls, 403) },
    );
    const { c } = await completeSetup(h);
    await h.ctx.providers.update('docker_proxy', { enabled: true }, 'test');
    const s = (await c.post('/api/v1/admin/services/scan')).json() as ServicesStatus;
    expect(s).toMatchObject({ error: 'forbidden', containers: [] });
    await expect(h.ctx.egress.docker('/containers/aaa/start')).rejects.toMatchObject({
      code: 'host_not_allowed',
    });
    await expect(h.ctx.egress.docker('/../secrets')).rejects.toMatchObject({ code: 'host_not_allowed' });
    await h.close();

    h = await makeHarness({}, { docker: fake(calls) });
    const { c: c2 } = await completeSetup(h);
    await h.ctx.providers.update('docker_proxy', { enabled: true }, 'test');
    expect((await c2.get('/api/v1/admin/services')).json()).toMatchObject({
      configured: false,
      enabled: false,
    });
    await expect(h.ctx.egress.docker('/version')).rejects.toMatchObject({ code: 'provider_disabled' });
  });
});
