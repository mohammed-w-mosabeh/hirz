import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { TOP_PORTS, type NetworkList } from '@hirz/shared';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { isPrivateMac, JOB_OUI_SYNC, parseManuf } from '../src/network/oui.ts';
import { completeSetup, makeHarness, type Client, type Harness } from './harness.ts';

/** Router facts from UPnP IGD, and OUI vendor names (ADR 0024 amendment 2.6b). Synthetic data only. */

let h: Harness;
let c: Client;
let userId: string;
afterEach(async () => h.close());

const calls: TransportRequest[] = [];
let manuf = '';
const transport = async (req: TransportRequest): Promise<TransportResponse> => {
  calls.push(req);
  return { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from(manuf) };
};

const probes: { ip: string; ports: readonly number[] }[] = [];
let probeOpen: number[] = [];
const outsideProbe = async (ip: string, ports: readonly number[]) => {
  probes.push({ ip, ports });
  return probeOpen;
};

async function start() {
  calls.length = 0;
  probes.length = 0;
  h = await makeHarness({}, { transport, outsideProbe });
  ({ c, userId } = await completeSetup(h));
  const net = (
    (await c.post('/api/v1/networks', { name: 'Home', cidrs: ['192.168.50.0/24'] })).json() as NetworkList
  ).networks[0]!;
  await c.post(`/api/v1/networks/${net.id}/consent`, { confirm: true });
  const created = (await c.post(`/api/v1/networks/${net.id}/agents`, { name: 'Pi' })).json();
  const enrolled = (
    await h.app.inject({
      method: 'POST',
      url: '/api/agent/v1/enroll',
      payload: { code: created.enrollCode, version: '0.1.0', platform: 'linux/amd64' },
    })
  ).json() as { token: string };
  const report = (body: Record<string, unknown>, remoteAddress = '127.0.0.1') =>
    h.app.inject({
      method: 'POST',
      url: '/api/agent/v1/report',
      remoteAddress,
      headers: { authorization: `Bearer ${enrolled.token}` },
      payload: {
        networkId: net.id,
        startedAt: Date.now() - 1000,
        finishedAt: Date.now(),
        version: '0.1.0',
        devices: [],
        ...body,
      },
    });
  return { net, report };
}
const networks = async () => ((await c.get('/api/v1/networks')).json() as NetworkList).networks;
const openKinds = async () =>
  (await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!)).rows
    .filter((r) => r.status === 'open')
    .map((r) => r.kind);

const mapping = (client: string, ext: number, enabled = true) => ({
  protocol: 'TCP',
  externalPort: ext,
  internalClient: client,
  internalPort: 22,
  description: 'marker-nas-ssh',
  enabled,
});

describe('router facts (UPnP IGD)', () => {
  it('stores them encrypted, drops outside mappings, raises UPnP findings, clears on CIDR change', async () => {
    const { net, report } = await start();
    const res = await report({
      devices: [{ ip: '192.168.50.1', mac: 'aa:bb:cc:00:00:01', openPorts: [80] }],
      router: {
        ip: '192.168.50.1',
        upnp: true,
        manufacturer: 'Synthetic',
        model: 'R1',
        mappings: [
          mapping('192.168.50.20', 2222),
          mapping('192.168.50.21', 8080, false),
          mapping('10.9.9.9', 3389), // outside the network: dropped
        ],
      },
      dnsServers: ['192.168.50.1'],
    });
    expect(res.statusCode, res.body).toBe(200);

    const r = (await networks())[0]!.router!;
    expect(r).toMatchObject({ ip: '192.168.50.1', upnp: true, model: 'R1', dnsServers: ['192.168.50.1'] });
    expect(r.mappings.map((m) => m.internalClient)).toEqual(['192.168.50.20', '192.168.50.21']);
    const raw = JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM networks').all());
    expect(raw).not.toMatch(/marker-nas|Synthetic/);

    const kinds = await openKinds();
    expect(kinds).toContain('net_upnp_enabled');
    expect(kinds).toContain('net_upnp_mapping');
    const ev = await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!);
    const m = ev.rows.find((x) => x.kind === 'net_upnp_mapping')!;
    expect(JSON.stringify(m)).not.toMatch(/marker-nas|2222/);

    // UPnP off and no mappings: both findings resolve.
    await report({ router: { ip: '192.168.50.1', upnp: false, mappings: [] } });
    expect(await openKinds()).not.toContain('net_upnp_enabled');
    expect(await openKinds()).not.toContain('net_upnp_mapping');

    // A gateway outside the network is ignored.
    await report({ router: { ip: '10.0.0.1', upnp: true, mappings: [] } });
    expect((await networks())[0]!.router!.ip).toBe('192.168.50.1');

    // New prefixes: the old router facts go with the old consent.
    await c.req('PATCH', `/api/v1/networks/${net.id}`, { cidrs: ['192.168.60.0/24'] });
    expect((await networks())[0]!.router).toBeNull();
  });

  it('rejects malformed router facts', async () => {
    const { report } = await start();
    const bad = await report({
      router: { ip: '192.168.50.1', upnp: true, mappings: [{ ...mapping('192.168.50.2', 70000) }] },
    });
    expect(bad.statusCode).toBe(400);
    const extra = await report({ router: { ip: '192.168.50.1', upnp: true, mappings: [], password: 'x' } });
    expect(extra.statusCode).toBe(400);
  });
});

const MANUF = [
  '# comment',
  'AA:BB:CC\tSynth\tSynthetic Devices Ltd',
  '24:0A:C4\tEspressif\tEspressif Inc.',
  '70:B3:D5:12:30:00/36\tTiny\tTiny Block Corp',
  '00:1B:C5:0A:00:00/28\tMid\tMid Block Inc',
  'not a line',
  'ZZ:ZZ:ZZ\tBad',
  ...Array.from({ length: 1200 }, (_, i) => {
    const hex = (0x100000 + i).toString(16).padStart(6, '0');
    return `${hex.slice(0, 2)}:${hex.slice(2, 4)}:${hex.slice(4, 6)}\tV${i}`;
  }),
].join('\n');

describe('OUI vendors', () => {
  it('parses manuf strictly', () => {
    const e = parseManuf(MANUF);
    expect(e.find((x) => x.prefix === '24:aabbcc')).toMatchObject({ vendor: 'Synthetic Devices Ltd' });
    expect(e.find((x) => x.prefix === '36:70b3d5123')).toMatchObject({ bits: 36, vendor: 'Tiny Block Corp' });
    expect(e.find((x) => x.prefix === '28:001bc50')).toMatchObject({ bits: 28 });
    expect(e.some((x) => x.vendor === 'Bad')).toBe(false);
    expect(isPrivateMac('da:00:00:00:00:01')).toBe(true);
    expect(isPrivateMac('aa:00:00:00:00:01')).toBe(true);
    expect(isPrivateMac('a8:00:00:00:00:01')).toBe(false);
  });

  it('is off by default; when on, syncs weekly and names vendors on read (not for private MACs)', async () => {
    manuf = MANUF;
    const { report } = await start();
    await report({
      devices: [
        { ip: '192.168.50.2', mac: '70:b3:d5:12:34:56', openPorts: [] },
        { ip: '192.168.50.3', mac: 'da:a1:19:00:00:01', openPorts: [] },
      ],
    });
    // Off: no fetch scheduled, no vendor.
    expect(await h.ctx.oui.enabled()).toBe(false);
    expect(calls.filter((x) => x.url.hostname === 'www.wireshark.org')).toHaveLength(0);
    expect((await networks())[0]!.devices.every((d) => d.vendor === null)).toBe(true);

    await h.ctx.providers.update('oui_manuf', { enabled: true }, 'test');
    expect(await h.ctx.oui.enabled()).toBe(true);
    expect(await h.ctx.oui.sync()).toBeGreaterThan(1000);
    const sent = calls.find((x) => x.url.hostname === 'www.wireshark.org')!;
    expect(sent.url.pathname).toBe('/download/automated/data/manuf');

    const devs = (await networks())[0]!.devices;
    expect(devs.find((d) => d.ip === '192.168.50.2')).toMatchObject({
      vendor: 'Tiny Block Corp',
      privateMac: false,
    });
    expect(devs.find((d) => d.ip === '192.168.50.3')).toMatchObject({ vendor: null, privateMac: true });

    // A broken download keeps the previous table.
    manuf = 'garbage';
    await expect(h.ctx.oui.sync()).rejects.toThrow();
    expect((await networks())[0]!.devices.find((d) => d.ip === '192.168.50.2')!.vendor).toBe(
      'Tiny Block Corp',
    );

    const sched = await Promise.all(h.ctx.oui.schedules.map((s) => s(Date.now())));
    expect(sched.flat().map((j) => j.kind)).toEqual([JOB_OUI_SYNC]);
  });
});

describe('Wi-Fi settings, agent Wi-Fi, router and IoT heuristics (2.6c)', () => {
  it('manual settings win over the agent; the SSID is sealed; weak Wi-Fi and WPS are findings', async () => {
    const { net, report } = await start();
    expect((await networks())[0]!.wifi).toEqual({
      security: 'unknown',
      wps: 'unknown',
      guestNetwork: 'unknown',
      detected: null,
      effectiveSecurity: 'unknown',
    });

    expect((await report({ wifi: { ssid: 'marker-ssid', security: 'wep' } })).statusCode).toBe(200);
    let w = (await networks())[0]!.wifi;
    expect(w.detected).toMatchObject({ ssid: 'marker-ssid', security: 'wep' });
    expect(w.effectiveSecurity).toBe('wep');
    const raw = () => JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM networks').all());
    expect(raw()).not.toMatch(/marker-ssid/);
    expect(await openKinds()).toContain('net_wifi_weak');

    const put = await c.req('PUT', `/api/v1/networks/${net.id}/wifi`, {
      security: 'wpa3',
      wps: 'yes',
      guestNetwork: 'no',
    });
    expect(put.statusCode, put.body).toBe(200);
    w = (await networks())[0]!.wifi;
    expect(w).toMatchObject({ security: 'wpa3', wps: 'yes', effectiveSecurity: 'wpa3' });
    let kinds = await openKinds();
    expect(kinds).not.toContain('net_wifi_weak');
    expect(kinds).toContain('net_wps_on');

    // WPA3 everywhere auto-ticks the Wi-Fi checklist item.
    const cl = (await c.get('/api/v1/checklist')).json() as {
      items: { key: string; state: string; autoDone: boolean }[];
    };
    expect(cl.items.find((i) => i.key === 'wifi_encryption')).toMatchObject({
      state: 'done',
      autoDone: true,
    });

    await c.req('PUT', `/api/v1/networks/${net.id}/wifi`, {
      security: 'wpa3',
      wps: 'no',
      guestNetwork: 'no',
    });
    kinds = await openKinds();
    expect(kinds).not.toContain('net_wps_on');

    expect(
      (
        await c.req('PUT', `/api/v1/networks/${net.id}/wifi`, {
          security: 'wpa4',
          wps: 'no',
          guestNetwork: 'no',
        })
      ).statusCode,
    ).toBe(400);

    // New prefixes drop what the agent saw.
    await c.req('PATCH', `/api/v1/networks/${net.id}`, { cidrs: ['192.168.60.0/24'] });
    expect((await networks())[0]!.wifi.detected).toBeNull();
  });

  it('router on the default-password list: reminder until the checklist item is done; no login', async () => {
    const { report } = await start();
    calls.length = 0;
    await report({
      router: { ip: '192.168.50.1', upnp: false, manufacturer: 'NETGEAR, Inc.', mappings: [] },
    });
    expect(await openKinds()).toContain('net_router_default_password');
    expect(calls).toHaveLength(0);
    expect((await c.req('PUT', '/api/v1/checklist/router_password', { state: 'done' })).statusCode).toBe(200);
    expect(await openKinds()).not.toContain('net_router_default_password');

    await report({ router: { ip: '192.168.50.1', upnp: false, manufacturer: 'AVM GmbH', mappings: [] } });
    await c.req('PUT', '/api/v1/checklist/router_password', { state: 'todo' });
    expect(await openKinds()).not.toContain('net_router_default_password');
  });

  it('smart devices on a main network are a finding (count only); a guest network clears it', async () => {
    manuf = MANUF;
    const { net, report } = await start();
    await report({
      devices: [
        { ip: '192.168.50.40', mac: '24:0a:c4:00:00:01', openPorts: [] },
        { ip: '192.168.50.41', mac: '24:0a:c4:00:00:02', openPorts: [] },
        { ip: '192.168.50.42', mac: 'aa:bb:cc:00:00:09', openPorts: [] },
      ],
    });
    // No vendor data yet → no heuristic.
    expect(await openKinds()).not.toContain('net_iot_main_network');
    await h.ctx.providers.update('oui_manuf', { enabled: true }, 'test');
    await h.ctx.oui.sync();
    const ev = await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!);
    const f = ev.rows.find((r) => r.kind === 'net_iot_main_network' && r.status === 'open')!;
    expect(f.detailsJson).toMatchObject({ count: 2 });
    expect(JSON.stringify(f)).not.toMatch(/24:0a|192\.168\.50\.4/);

    await c.req('PUT', `/api/v1/networks/${net.id}/wifi`, {
      security: 'unknown',
      wps: 'unknown',
      guestNetwork: 'yes',
    });
    expect(await openKinds()).not.toContain('net_iot_main_network');
  });
});

describe('public address and router settings (2.6d)', () => {
  // A real-looking public address: nothing is ever sent to it in these tests.
  const HOME = '81.2.69.160';

  it('records a public source address sealed; ignores private ones; the router WAN address wins', async () => {
    const { net, report } = await start();
    await report({}, '192.168.50.9');
    expect((await networks())[0]!.publicIp).toBeNull();

    await report({}, `::ffff:${HOME}`);
    expect((await networks())[0]!.publicIp).toMatchObject({ ip: HOME, agentIp: HOME, doubleNat: false });
    const raw = () => JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM networks').all());
    expect(raw()).not.toContain(HOME);

    // The router says its WAN address is private: behind the ISP modem or carrier-grade NAT.
    await report(
      { router: { ip: '192.168.50.1', upnp: true, externalIp: '100.72.1.2', mappings: [] } },
      HOME,
    );
    expect((await networks())[0]!.publicIp).toMatchObject({
      ip: HOME,
      routerIp: '100.72.1.2',
      doubleNat: true,
    });

    await report({ router: { ip: '192.168.50.1', upnp: true, externalIp: '81.2.69.161', mappings: [] } });
    expect((await networks())[0]!.publicIp).toMatchObject({ ip: '81.2.69.161', doubleNat: false });

    await c.req('PATCH', `/api/v1/networks/${net.id}`, { cidrs: ['192.168.60.0/24'] });
    expect((await networks())[0]!.publicIp).toBeNull();
  });

  it('router settings: remote admin and stale firmware are findings; recent firmware auto-ticks', async () => {
    const { net, report } = await start();
    await report({}); // network facts count from the baseline report on
    const put = (body: unknown) => c.req('PUT', `/api/v1/networks/${net.id}/router-settings`, body);
    const old = Date.now() - 400 * 86_400_000;
    expect((await put({ remoteAdmin: 'yes', autoUpdate: 'no', firmwareUpdatedAt: old })).statusCode).toBe(
      200,
    );
    expect((await networks())[0]!.routerSettings).toEqual({
      remoteAdmin: 'yes',
      autoUpdate: 'no',
      firmwareUpdatedAt: old,
    });
    let kinds = await openKinds();
    expect(kinds).toContain('net_router_remote_admin');
    expect(kinds).toContain('net_router_firmware_old');

    expect(
      (await put({ remoteAdmin: 'no', autoUpdate: 'no', firmwareUpdatedAt: Date.now() })).statusCode,
    ).toBe(200);
    kinds = await openKinds();
    expect(kinds).not.toContain('net_router_remote_admin');
    expect(kinds).not.toContain('net_router_firmware_old');
    const cl = (await c.get('/api/v1/checklist')).json() as { items: { key: string; autoDone: boolean }[] };
    expect(cl.items.find((i) => i.key === 'router_updates')!.autoDone).toBe(true);

    expect(
      (await put({ remoteAdmin: 'no', autoUpdate: 'no', firmwareUpdatedAt: Date.now() + 5 * 86_400_000 }))
        .statusCode,
    ).toBe(400);
    expect((await put({ remoteAdmin: 'maybe', autoUpdate: 'no', firmwareUpdatedAt: null })).statusCode).toBe(
      400,
    );
  });
});

describe('check from outside (2.6e)', () => {
  const HOME = '81.2.69.160';
  const OTHER = '81.2.69.200';
  const agentPost = (url: string, payload: object, remoteAddress = OTHER) =>
    h.app.inject({ method: 'POST', url, payload, remoteAddress });

  it('the Go agent and the server share one port list', () => {
    const go = readFileSync(new URL('../../../agent/internal/agent/outside.go', import.meta.url), 'utf8');
    const block = /var TopPorts = \[\]int\{([^}]*)\}/.exec(go)![1]!;
    expect(block.match(/\d+/g)!.map(Number)).toEqual([...TOP_PORTS]);
  });

  it('manual mode: confirm the observed address, one-time code, refused from inside, findings', async () => {
    const { net, report } = await start();
    const o = async () => (await networks())[0]!.outside;
    expect(await o()).toMatchObject({ target: null, serverBlocked: 'disabled', result: null });
    expect((await c.post(`/api/v1/networks/${net.id}/outside/consent`, { ip: HOME })).statusCode).toBe(409);

    await report({}, HOME);
    expect(await o()).toMatchObject({ target: HOME, consentIp: null });
    expect((await c.post(`/api/v1/networks/${net.id}/outside/code`, {})).statusCode).toBe(409);
    // Only the observed address can be confirmed.
    expect((await c.post(`/api/v1/networks/${net.id}/outside/consent`, { ip: OTHER })).statusCode).toBe(409);
    expect((await c.post(`/api/v1/networks/${net.id}/outside/consent`, { ip: HOME })).statusCode).toBe(200);

    const made = await c.post(`/api/v1/networks/${net.id}/outside/code`, {});
    expect(made.statusCode, made.body).toBe(200);
    const { code } = made.json() as { code: string };
    expect(code).toMatch(/^hirz_out_net_/);
    expect(JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM networks').all())).not.toContain(
      code,
    );

    const task = await agentPost('/api/agent/v1/outside/task', { code });
    expect(task.statusCode, task.body).toBe(200);
    expect(task.json()).toMatchObject({ networkId: net.id, target: HOME, ports: [...TOP_PORTS] });
    expect(
      (await agentPost('/api/agent/v1/outside/task', { code: code.slice(0, -1) + 'x' })).statusCode,
    ).toBe(401);

    // Sent from the home address itself: the computer is inside, the result would be wrong.
    const inside = await agentPost('/api/agent/v1/outside/result', { code, openPorts: [80] }, HOME);
    expect(inside.statusCode).toBe(409);
    expect(inside.json().detail).toBe('inside_network');

    const ok = await agentPost('/api/agent/v1/outside/result', { code, openPorts: [23, 22, 12345] });
    expect(ok.statusCode, ok.body).toBe(204);
    expect((await agentPost('/api/agent/v1/outside/result', { code, openPorts: [] })).statusCode).toBe(401);
    expect((await o()).result).toMatchObject({
      ip: HOME,
      openPorts: [22, 23],
      riskyPorts: [23],
      via: 'manual',
    });

    const ev = await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!);
    const open = ev.rows.filter((r) => r.status === 'open');
    expect(open.find((r) => r.kind === 'net_exposed_port')).toMatchObject({ severity: 1000 });
    expect(open.find((r) => r.kind === 'net_router_admin_exposed')!.detailsJson).toMatchObject({
      ports: '22,23',
    });
  });

  it('a UPnP forward explains a web port: exposed, but not "admin"', async () => {
    const { net, report } = await start();
    await report(
      {
        router: {
          ip: '192.168.50.1',
          upnp: true,
          mappings: [
            {
              protocol: 'TCP',
              externalPort: 443,
              internalClient: '192.168.50.20',
              internalPort: 443,
              description: 'nas',
              enabled: true,
            },
          ],
        },
      },
      HOME,
    );
    await c.post(`/api/v1/networks/${net.id}/outside/consent`, { ip: HOME });
    const { code } = (await c.post(`/api/v1/networks/${net.id}/outside/code`, {})).json() as { code: string };
    await agentPost('/api/agent/v1/outside/result', { code, openPorts: [443] });
    const kinds = await openKinds();
    expect(kinds).toContain('net_exposed_port');
    expect(kinds).not.toContain('net_router_admin_exposed');
    const ev = await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!);
    expect(ev.rows.find((r) => r.kind === 'net_exposed_port')!.severity).toBe(600);
  });

  it('server mode: provider on, outside server, consented address only; queued and probed', async () => {
    const { net, report } = await start();
    await report({}, HOME);
    await c.post(`/api/v1/networks/${net.id}/outside/consent`, { ip: HOME });
    expect((await c.post(`/api/v1/networks/${net.id}/outside/check`, {})).statusCode).toBe(409);
    await h.ctx.providers.update('outside_check', { enabled: true }, 'test');
    expect((await networks())[0]!.outside.serverBlocked).toBeNull();

    expect((await c.post(`/api/v1/networks/${net.id}/outside/check`, {})).statusCode).toBe(200);
    const jobs = h.ctx.h
      .sqlite!.client.prepare("SELECT payload FROM jobs WHERE kind='outside-check'")
      .all() as {
      payload: string;
    }[];
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload).not.toContain(HOME);

    probeOpen = [3389];
    expect(await h.ctx.networkService.runServerCheck(net.id)).toBe(true);
    expect(probes).toEqual([{ ip: HOME, ports: TOP_PORTS }]);
    expect((await networks())[0]!.outside.result).toMatchObject({ openPorts: [3389], via: 'server' });

    const sched = await Promise.all(h.ctx.networkService.schedules.map((f) => f(Date.now())));
    expect(sched.flat().filter((j) => j.kind === 'outside-check')).toHaveLength(1);

    // Provider off again: nothing runs, even for a queued job.
    await h.ctx.providers.update('outside_check', { enabled: false }, 'test');
    expect(await h.ctx.networkService.runServerCheck(net.id)).toBe(false);
    expect(probes).toHaveLength(1);
    probeOpen = [];
  });

  it('the egress gate: provider on, public IPv4 only', async () => {
    await start();
    await expect(h.ctx.egress.tcpProbe('outside_check', HOME, [80])).rejects.toThrow(/provider_disabled/);
    await h.ctx.providers.update('outside_check', { enabled: true }, 'test');
    for (const ip of ['192.168.1.1', '100.64.0.1', '127.0.0.1', '203.0.113.9', '::1', 'example.com'])
      await expect(h.ctx.egress.tcpProbe('outside_check', ip, [80])).rejects.toThrow(/blocked_address/);
    expect(probes).toHaveLength(0);
    await h.ctx.egress.tcpProbe('outside_check', HOME, [80]);
    expect(probes).toHaveLength(1);
  });

  it('server mode refuses when the server is inside the home or the addresses disagree', async () => {
    const { net, report } = await start();
    await h.ctx.providers.update('outside_check', { enabled: true }, 'test');
    // Server on the LAN: the agent arrives from a private address; only the router knows the public one.
    await report(
      { router: { ip: '192.168.50.1', upnp: true, externalIp: HOME, mappings: [] } },
      '192.168.50.9',
    );
    expect((await networks())[0]!.outside).toMatchObject({ target: HOME, serverBlocked: 'server_inside' });
    await c.post(`/api/v1/networks/${net.id}/outside/consent`, { ip: HOME });
    expect(await h.ctx.networkService.runServerCheck(net.id)).toBe(false);
    expect((await c.post(`/api/v1/networks/${net.id}/outside/check`, {})).statusCode).toBe(409);
    // Manual mode still works.
    expect((await c.post(`/api/v1/networks/${net.id}/outside/code`, {})).statusCode).toBe(200);

    // The agent arrives from another public address (a VPN?): the router's address is the target.
    await report({ router: { ip: '192.168.50.1', upnp: true, externalIp: HOME, mappings: [] } }, OTHER);
    expect((await networks())[0]!.outside).toMatchObject({ target: HOME, serverBlocked: 'mismatch' });
    expect(await h.ctx.networkService.runServerCheck(net.id)).toBe(false);
    expect(probes).toHaveLength(0);
  });
});
