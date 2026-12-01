import { afterEach, describe, expect, it } from 'vitest';
import type { NetworkList } from '@hirz/shared';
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

async function start() {
  calls.length = 0;
  h = await makeHarness({}, { transport });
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
