import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fromBase64Url, verifyDetached } from '@hirz/crypto';
import type { AgentConfigPayload, NetworkList } from '@hirz/shared';
import {
  addUser,
  completeSetup,
  makeHarness,
  registerPasskey,
  type Client,
  type Harness,
} from './harness.ts';

/** Home network and agent API (ADR 0024). Synthetic LAN data. */

let h: Harness;
let c: Client;
let userId: string;
beforeEach(async () => {
  h = await makeHarness();
  ({ c, userId } = await completeSetup(h));
});
afterEach(async () => h.close());

const HOUR = 3_600_000;
const agentReq = (token: string | null, method: string, url: string, body?: unknown) =>
  h.app.inject({
    method: method as 'GET',
    url,
    remoteAddress: '10.8.8.8',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(body !== undefined ? { payload: body as object } : {}),
  });
const networks = async (cl = c) => ((await cl.get('/api/v1/networks')).json() as NetworkList).networks;

async function setup(consent = true) {
  const res = await c.post('/api/v1/networks', { name: 'Home', cidrs: ['192.168.50.0/24'] });
  expect(res.statusCode, res.body).toBe(200);
  const net = (res.json() as NetworkList).networks[0]!;
  if (consent) await c.post(`/api/v1/networks/${net.id}/consent`, { confirm: true });
  const created = (await c.post(`/api/v1/networks/${net.id}/agents`, { name: 'Pi' })).json();
  const enrolled = await agentReq(null, 'POST', '/api/agent/v1/enroll', {
    code: created.enrollCode,
    version: '0.1.0',
    platform: 'linux/arm64',
  });
  expect(enrolled.statusCode, enrolled.body).toBe(200);
  return {
    net,
    enrollCode: created.enrollCode as string,
    ...(enrolled.json() as { agentId: string; token: string; signingKey: string }),
  };
}
const report = (token: string, networkId: string, devices: unknown[]) =>
  agentReq(token, 'POST', '/api/agent/v1/report', {
    networkId,
    startedAt: Date.now() - 1000,
    finishedAt: Date.now(),
    version: '0.1.0',
    devices,
  });

async function householdMember() {
  expect((await c.post('/api/v1/household', { name: 'Home' })).statusCode).toBe(200);
  const inv = (await c.post('/api/v1/household/invites', { role: 'member' })).json();
  const m = h.client();
  const res = await m.post(`/api/v1/invites/${inv.token}/accept`, {
    displayName: 'kid',
    handle: 'kid',
    locale: 'en',
  });
  expect(res.statusCode, res.body).toBe(200);
  await registerPasskey(h, m);
  return m;
}

describe('networks', () => {
  it('in a household the network is the household’s: members see it read-only and can’t create one', async () => {
    const m = await householdMember();
    const { net } = await setup();
    expect((await networks())[0]).toMatchObject({ ownerType: 'household', canManage: true });
    const seen = await networks(m);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ id: net.id, canManage: false });
    expect((await m.req('PATCH', `/api/v1/networks/${net.id}`, { name: 'x' })).json().code).toBe('forbidden');
    expect((await m.post('/api/v1/networks', { name: 'Mine', cidrs: ['192.168.9.0/24'] })).json().code).toBe(
      'forbidden',
    );
  });

  it('validates CIDRs and needs consent before the agent gets targets; editing CIDRs clears consent', async () => {
    expect((await c.post('/api/v1/networks', { name: 'x', cidrs: ['8.8.8.0/24'] })).statusCode).toBe(400);
    expect((await c.post('/api/v1/networks', { name: 'x', cidrs: ['10.0.0.0/8'] })).statusCode).toBe(400);
    const { net, token, signingKey } = await setup(false);
    let cfg = (await agentReq(token, 'GET', '/api/agent/v1/config')).json();
    let payload = JSON.parse(cfg.payload) as AgentConfigPayload;
    expect(payload.cidrs).toEqual([]);
    expect(payload.ports).toHaveLength(100);
    expect(await verifyDetached(fromBase64Url(signingKey), cfg.payload, fromBase64Url(cfg.sig))).toBe(true);
    expect(
      await verifyDetached(
        fromBase64Url(signingKey),
        cfg.payload.replace('[]', '["0.0.0.0/0"]'),
        fromBase64Url(cfg.sig),
      ),
    ).toBe(false);
    expect((await report(token, net.id, [])).json().code).toBe('conflict');

    await c.post(`/api/v1/networks/${net.id}/consent`, { confirm: true });
    cfg = (await agentReq(token, 'GET', '/api/agent/v1/config')).json();
    payload = JSON.parse(cfg.payload) as AgentConfigPayload;
    expect(payload).toMatchObject({ networkId: net.id, cidrs: ['192.168.50.0/24'] });
    expect(payload.expiresAt - payload.issuedAt).toBe(24 * HOUR);

    await c.req('PATCH', `/api/v1/networks/${net.id}`, { cidrs: ['192.168.51.0/24'] });
    expect((await networks())[0]!.consentAt).toBeNull();
    const audit = (await h.ctx.audit.list({ limit: 50 })).map((e) => e.action);
    expect(audit).toEqual(
      expect.arrayContaining(['network.add', 'network.consent', 'agent.add', 'agent.enrolled']),
    );
  });

  it('enrolment codes are single-use; tokens only work on agent routes; revoking cuts the agent off', async () => {
    const { net, enrollCode, token } = await setup();
    expect(
      (
        await agentReq(null, 'POST', '/api/agent/v1/enroll', {
          code: enrollCode,
          version: '1',
          platform: 'x',
        })
      ).statusCode,
    ).toBe(401);
    expect((await agentReq(token, 'GET', '/api/v1/networks')).statusCode).toBe(401);
    expect((await agentReq(token, 'GET', '/api/v1/me')).statusCode).toBe(401);
    expect((await c.get('/api/agent/v1/config')).json().code).toBe('unauthenticated');
    expect((await agentReq('hirz_agt_' + 'x'.repeat(43), 'GET', '/api/agent/v1/config')).statusCode).toBe(
      401,
    );
    const raw = JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM agents').all());
    expect(raw).not.toContain(token);
    expect(raw).not.toContain(enrollCode);

    const agentId = (await networks())[0]!.agents[0]!.id;
    expect((await c.req('DELETE', `/api/v1/networks/${net.id}/agents/${agentId}`)).statusCode).toBe(204);
    expect((await agentReq(token, 'GET', '/api/agent/v1/config')).statusCode).toBe(401);
  });

  it('ingests reports: baseline, CIDR filter, encrypted MACs, new-device alert, trust and findings', async () => {
    const { net, token } = await setup();
    await h.ctx.providers.update('ntfy', { enabled: true }, 'test');
    await c.post('/api/v1/notifications/channels', {
      name: 'Phone',
      config: { type: 'ntfy', topic: 'marker_net' },
    });
    const first = await report(token, net.id, [
      {
        ip: '192.168.50.1',
        mac: 'AA:BB:CC:00:00:01',
        hostname: 'marker-router.lan',
        openPorts: [53, 80, 443],
      },
      { ip: '192.168.50.20', mac: 'aa:bb:cc:00:00:02', openPorts: [22, 445] },
      { ip: '10.1.1.1', mac: 'aa:bb:cc:00:00:03', openPorts: [80] }, // outside the network: dropped
    ]);
    expect(first.json()).toEqual({ added: 2, dropped: 1, baseline: true });
    const notifies = () =>
      (
        h.ctx.h.sqlite!.client.prepare("SELECT payload FROM jobs WHERE kind='notify'").all() as {
          payload: string;
        }[]
      ).filter((r) => r.payload.includes('new_device'));
    expect(notifies()).toHaveLength(0);

    // Same router with a new IP is the same device; a new MAC is a new device.
    expect(
      (
        await report(token, net.id, [
          { ip: '192.168.50.2', mac: 'aa:bb:cc:00:00:01', openPorts: [53, 80] },
          { ip: '192.168.50.30', mac: 'aa:bb:cc:00:00:04', openPorts: [] },
        ])
      ).json(),
    ).toEqual({ added: 1, dropped: 0, baseline: false });
    expect(notifies()).toHaveLength(1);
    expect(notifies()[0]!.payload).not.toMatch(/aa:bb|marker-router/i);

    const devs = (await networks())[0]!.devices;
    expect(devs).toHaveLength(3);
    const router = devs.find((d) => d.mac === 'aa:bb:cc:00:00:01')!;
    expect(router).toMatchObject({ ip: '192.168.50.2', hostname: 'marker-router.lan', trusted: null });
    expect(devs.find((d) => d.mac === 'aa:bb:cc:00:00:02')!.riskyPorts).toEqual([445]);
    const raw = JSON.stringify(h.ctx.h.sqlite!.client.prepare('SELECT * FROM net_devices').all());
    expect(raw).not.toMatch(/aa:bb|marker-router/i);

    const ev = await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!);
    const kinds = ev.rows.filter((r) => r.status === 'open').map((r) => r.kind);
    expect(kinds.filter((k) => k === 'net_device_unknown')).toHaveLength(3);
    expect(kinds).toContain('net_risky_port');
    expect(h.ctx.findingsService.score(ev).pillars.find((p) => p.pillar === 'network')!.score).not.toBeNull();

    await c.req('PATCH', `/api/v1/networks/${net.id}/devices/${router.id}`, { trusted: true });
    const ev2 = await h.ctx.findingsService.evaluate((await h.ctx.users.byId(userId))!);
    expect(ev2.rows.filter((r) => r.status === 'open' && r.kind === 'net_device_unknown')).toHaveLength(2);
  });

  it('agent-offline: alerts once per episode, finding while silent, clears on the next report', async () => {
    const { net, token } = await setup();
    await report(token, net.id, []);
    expect(await h.ctx.networkService.checkOffline(Date.now() + 25 * HOUR)).toBe(1);
    expect(await h.ctx.networkService.checkOffline(Date.now() + 26 * HOUR)).toBe(0);
    const facts = await h.ctx.networkService.facts(userId, Date.now() + 25 * HOUR);
    expect(facts.agentsOffline).toEqual([{ id: expect.any(String), label: 'Pi' }]);
    await report(token, net.id, []);
    expect((await h.ctx.network.agentsFor([net.id]))[0]!.offlineNotifiedAt).toBeNull();
  });

  it('access: household members see household networks read-only; outsiders see nothing', async () => {
    const { net } = await setup();
    const o = await addUser(h);
    expect(await networks(o.c)).toEqual([]);
    expect((await o.c.req('PATCH', `/api/v1/networks/${net.id}`, { name: 'x' })).json().code).toBe(
      'not_found',
    );
    expect((await o.c.post(`/api/v1/networks/${net.id}/agents`, { name: 'x' })).json().code).toBe(
      'not_found',
    );
    // Purging the owner's data removes their own network.
    expect((await h.ctx.network.visible(userId, null)).length).toBe(1);
    const { purgeUserData } = await import('../src/data/purge.ts');
    await purgeUserData(h.ctx.h, userId);
    expect((await h.ctx.network.visible(userId, null)).length).toBe(0);
  });
});
