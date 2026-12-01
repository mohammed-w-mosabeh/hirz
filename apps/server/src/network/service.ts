import { randomBytes } from 'node:crypto';
import {
  agentSigningKeyPair,
  blindIndex,
  decrypt,
  encrypt,
  signDetached,
  toBase64Url,
  type SigningKeyPair,
} from '@hirz/crypto';
import { newId } from '@hirz/db';
import {
  AGENT_TOKEN_RE,
  HirzError,
  ipInCidrs,
  isPublicV4,
  unmapV4,
  RISKY_PORTS,
  TOP_PORTS,
  type Agent,
  type AgentConfigPayload,
  type AgentReport,
  type NetDevice,
  type Network,
  type RouterFacts,
  type RouterSettings,
  type WifiSecurity,
  type WifiSettings,
} from '@hirz/shared';
import type { NetLists } from './lists.ts';
import { isPrivateMac } from './oui.ts';
import type { HouseholdsRepo } from '../repos/households.ts';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import { sha256Hex } from '../repos/cli-devices.ts';
import {
  deviceAad,
  type AgentRow,
  type NetDeviceRow,
  type NetworkRepo,
  type NetworkRow,
} from '../repos/network.ts';

export const JOB_AGENT_OFFLINE = 'agent-offline';
const HOUR = 3_600_000;
export const OFFLINE_AFTER_MS = 24 * HOUR;
const ENROLL_TTL_MS = 30 * 60_000;
const CONFIG_TTL_MS = 24 * HOUR;
const SCAN_INTERVAL_MINUTES = 60;
const SEEN_EVERY_MS = 60_000;

export interface NetworkServiceDeps {
  repo: NetworkRepo;
  households: HouseholdsRepo;
  masterKey: Uint8Array;
  settingsKey: Uint8Array;
  bidxKey: Uint8Array;
  /** MAC → vendor (OUI); absent when vendor data is off. */
  vendor?: (mac: string | null) => Promise<string | null>;
  /** Router default-password and IoT vendor lists (2.6c); absent → those findings are off. */
  lists?: NetLists;
  /** Notify every user who can see the network (names nothing but the network). */
  notify?: (userIds: string[], event: 'new_device' | 'agent_offline', key: string) => Promise<void>;
}

/** Per-user facts for the findings engine (ADR 0024). */
export interface NetworkFacts {
  networks: number;
  devices: { id: string; label: string; trusted: boolean | null; riskyPorts: number[] }[];
  agentsOffline: { id: string; label: string }[];
  routers: { networkId: string; label: string; upnp: boolean; openMappings: number }[];
  routerSettings: {
    networkId: string;
    label: string;
    remoteAdmin: RouterSettings['remoteAdmin'];
    autoUpdate: RouterSettings['autoUpdate'];
    firmwareUpdatedAt: number | null;
  }[];
  wifi: {
    networkId: string;
    label: string;
    security: WifiSecurity;
    wps: WifiSettings['wps'];
    guestNetwork: WifiSettings['guestNetwork'];
    defaultPasswordRisk: boolean;
    iotDevices: number;
  }[];
}

type StoredRouter = RouterFacts & { dnsServers: string[]; at: number };
type StoredWifi = { ssid: string; security: WifiSecurity; at: number };
type StoredPublic = { ip: string; at: number };
type SealedColumn = 'router_enc' | 'wifi_enc' | 'public_enc';
const netAad = (id: string, column: SealedColumn) => ({ table: 'networks', column, rowId: id });

const token = (prefix: string) => `${prefix}${toBase64Url(randomBytes(32))}`;
export const riskyPorts = (ports: readonly number[]) => ports.filter((p) => p in RISKY_PORTS);

/** Home networks and the Hirz agent (PLAN §2.6, ADR 0024). */
export class NetworkService {
  private readonly d: NetworkServiceDeps;
  private signing: Promise<SigningKeyPair> | undefined;
  constructor(deps: NetworkServiceDeps) {
    this.d = deps;
  }

  private keys(): Promise<SigningKeyPair> {
    this.signing ??= agentSigningKeyPair(this.d.masterKey);
    return this.signing;
  }

  async signingPublicKey(): Promise<string> {
    return toBase64Url((await this.keys()).publicKey);
  }

  // ---- Access ----

  private async household(userId: string) {
    return this.d.households.membership(userId);
  }

  async access(userId: string, n: NetworkRow): Promise<{ view: boolean; manage: boolean }> {
    if (n.ownerType === 'user') return { view: n.ownerId === userId, manage: n.ownerId === userId };
    const m = await this.household(userId);
    const member = !!m && m.householdId === n.ownerId;
    return { view: member, manage: member && m.role === 'admin' };
  }

  /** The network, if the user may see it (else not_found); `manage` also requires manager rights. */
  async require(userId: string, id: string, manage = false): Promise<NetworkRow> {
    const n = await this.d.repo.network(id);
    if (!n) throw new HirzError('not_found');
    const a = await this.access(userId, n);
    if (!a.view) throw new HirzError('not_found');
    if (manage && !a.manage) throw new HirzError('forbidden');
    return n;
  }

  async visible(userId: string): Promise<NetworkRow[]> {
    return this.d.repo.visible(userId, (await this.household(userId))?.householdId ?? null);
  }

  /** Users who can see a network (for notifications). */
  async viewers(n: NetworkRow): Promise<string[]> {
    if (n.ownerType === 'user') return [n.ownerId];
    return (await this.d.households.members(n.ownerId)).map((m) => m.userId);
  }

  // ---- Presentation ----

  private async open(blob: Buffer | null, id: string, column: 'mac_enc' | 'hostname_enc') {
    if (!blob) return null;
    return new TextDecoder().decode(await decrypt(this.d.settingsKey, blob, deviceAad(id, column)));
  }

  private async unseal<T>(n: NetworkRow, column: SealedColumn): Promise<T | null> {
    const blob = { router_enc: n.routerEnc, wifi_enc: n.wifiEnc, public_enc: n.publicEnc }[column];
    if (!blob) return null;
    try {
      return JSON.parse(
        new TextDecoder().decode(await decrypt(this.d.settingsKey, blob, netAad(n.id, column))),
      ) as T;
    } catch {
      return null;
    }
  }
  private async seal(n: NetworkRow, column: SealedColumn, value: unknown): Promise<Buffer> {
    return Buffer.from(await encrypt(this.d.settingsKey, JSON.stringify(value), netAad(n.id, column)));
  }
  private routerOf = (n: NetworkRow) => this.unseal<StoredRouter>(n, 'router_enc');
  private wifiOf = (n: NetworkRow) => this.unseal<StoredWifi>(n, 'wifi_enc');
  private publicOf = (n: NetworkRow) => this.unseal<StoredPublic>(n, 'public_enc');

  /**
   * The home's public IPv4 (2.6d): the router's WAN address if it is public, else the address the agent
   * connected from (which is the ISP modem's when the router is behind it).
   */
  private async publicIpApi(n: NetworkRow): Promise<Network['publicIp']> {
    const [router, pub] = await Promise.all([this.routerOf(n), this.publicOf(n)]);
    const routerIp = router?.externalIp ?? null;
    const agentIp = pub?.ip ?? null;
    if (!routerIp && !agentIp) return null;
    const routerPublic = routerIp !== null && isPublicV4(routerIp);
    return {
      ip: routerPublic ? routerIp : agentIp,
      agentIp,
      routerIp,
      doubleNat: routerIp !== null && !routerPublic,
      at: Math.max(router?.externalIp ? router.at : 0, pub?.at ?? 0),
    };
  }

  /** Vendor on read: the stored one, else OUI; never for a randomised MAC. */
  private async vendorOf(d: NetDeviceRow, mac: string | null) {
    const privateMac = mac !== null && isPrivateMac(mac);
    const vendor = privateMac ? null : (d.vendor ?? (await this.d.vendor?.(mac)) ?? null);
    return { vendor, privateMac };
  }

  /** Manual security wins; the agent's value fills in only when the manual one is unknown. */
  private effectiveSecurity(n: NetworkRow, detected: StoredWifi | null): WifiSecurity {
    return n.wifiSecurity !== 'unknown' ? n.wifiSecurity : (detected?.security ?? 'unknown');
  }

  private agentApi(a: AgentRow, now: number): Agent {
    return {
      id: a.id,
      name: a.name,
      enrolled: a.tokenHash !== null,
      version: a.version,
      platform: a.platform,
      lastSeenAt: a.lastSeenAt,
      lastReportAt: a.lastReportAt,
      offline:
        a.tokenHash !== null && now - (a.lastReportAt ?? a.lastSeenAt ?? a.createdAt) > OFFLINE_AFTER_MS,
      createdAt: a.createdAt,
    };
  }

  async list(userId: string, now = Date.now()): Promise<Network[]> {
    const nets = await this.visible(userId);
    const ids = nets.map((n) => n.id);
    const [agents, devices] = await Promise.all([this.d.repo.agentsFor(ids), this.d.repo.devices(ids)]);
    return Promise.all(
      nets.map(async (n) => ({
        id: n.id,
        ownerType: n.ownerType,
        name: n.name,
        cidrs: n.cidrs,
        consentAt: n.consentAt,
        canManage: (await this.access(userId, n)).manage,
        agents: agents.filter((a) => a.networkId === n.id).map((a) => this.agentApi(a, now)),
        devices: await Promise.all(
          devices
            .filter((d) => d.networkId === n.id)
            .map(async (d): Promise<NetDevice> => {
              const mac = await this.open(d.macEnc, d.id, 'mac_enc');
              return {
                id: d.id,
                ip: d.ip,
                mac,
                hostname: await this.open(d.hostnameEnc, d.id, 'hostname_enc'),
                ...(await this.vendorOf(d, mac)),
                openPorts: d.openPorts,
                riskyPorts: riskyPorts(d.openPorts),
                trusted: d.trusted,
                firstSeen: d.firstSeen,
                lastSeen: d.lastSeen,
              };
            }),
        ),
        router: await this.routerOf(n),
        wifi: await this.wifiApi(n),
        routerSettings: {
          remoteAdmin: n.routerRemoteAdmin,
          autoUpdate: n.routerAutoUpdate,
          firmwareUpdatedAt: n.routerFirmwareAt,
        },
        publicIp: await this.publicIpApi(n),
        createdAt: n.createdAt,
      })),
    );
  }

  private async wifiApi(n: NetworkRow): Promise<Network['wifi']> {
    const detected = await this.wifiOf(n);
    return {
      security: n.wifiSecurity,
      wps: n.wifiWps,
      guestNetwork: n.wifiGuest,
      detected,
      effectiveSecurity: this.effectiveSecurity(n, detected),
    };
  }

  // ---- Management ----

  async setRouterSettings(n: NetworkRow, s: RouterSettings): Promise<void> {
    await this.d.repo.updateNetwork(n.id, {
      routerRemoteAdmin: s.remoteAdmin,
      routerAutoUpdate: s.autoUpdate,
      routerFirmwareAt: s.firmwareUpdatedAt,
    });
  }

  async setWifi(n: NetworkRow, w: WifiSettings): Promise<void> {
    await this.d.repo.updateNetwork(n.id, {
      wifiSecurity: w.security,
      wifiWps: w.wps,
      wifiGuest: w.guestNetwork,
    });
  }

  async create(
    userId: string,
    body: { name: string; cidrs: string[] },
    now = Date.now(),
  ): Promise<NetworkRow> {
    const m = await this.household(userId);
    // In a household the network is the household's, so only its admins create one.
    if (m && m.role !== 'admin') throw new HirzError('forbidden');
    const row: NetworkRow = {
      id: newId('net'),
      ownerType: m ? 'household' : 'user',
      ownerId: m ? m.householdId : userId,
      name: body.name,
      cidrs: body.cidrs,
      consentAt: null,
      consentBy: null,
      baselineAt: null,
      routerEnc: null,
      wifiEnc: null,
      wifiSecurity: 'unknown',
      wifiWps: 'unknown',
      wifiGuest: 'unknown',
      publicEnc: null,
      routerRemoteAdmin: 'unknown',
      routerAutoUpdate: 'unknown',
      routerFirmwareAt: null,
      createdAt: now,
    };
    await this.d.repo.insertNetwork(row);
    return row;
  }

  async update(n: NetworkRow, body: { name?: string; cidrs?: string[] }): Promise<void> {
    const cidrsChanged = body.cidrs !== undefined && JSON.stringify(body.cidrs) !== JSON.stringify(n.cidrs);
    await this.d.repo.updateNetwork(n.id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      // New targets need new consent (ADR 0024).
      // Router facts were filtered against the old prefixes, so they go too.
      ...(cidrsChanged
        ? {
            cidrs: body.cidrs,
            consentAt: null,
            consentBy: null,
            routerEnc: null,
            wifiEnc: null,
            publicEnc: null,
          }
        : {}),
    });
  }

  async consent(n: NetworkRow, userId: string, now = Date.now()): Promise<void> {
    await this.d.repo.updateNetwork(n.id, { consentAt: now, consentBy: userId });
  }

  async createAgent(n: NetworkRow, name: string, userId: string, now = Date.now()) {
    const code = token('hirz_agt_enroll_');
    const row: AgentRow = {
      id: newId('agt'),
      networkId: n.id,
      name,
      enrollHash: sha256Hex(code),
      enrollExpiresAt: now + ENROLL_TTL_MS,
      tokenHash: null,
      version: null,
      platform: null,
      lastSeenAt: null,
      lastReportAt: null,
      offlineNotifiedAt: null,
      createdBy: userId,
      createdAt: now,
    };
    await this.d.repo.insertAgent(row);
    return { agent: this.agentApi(row, now), enrollCode: code };
  }

  async setTrust(n: NetworkRow, deviceId: string, trusted: boolean | null): Promise<void> {
    const d = await this.d.repo.device(deviceId);
    if (!d || d.networkId !== n.id) throw new HirzError('not_found');
    await this.d.repo.updateDevice(d.id, { trusted });
  }

  // ---- Agent side ----

  async enroll(code: string, version: string, platform: string, now = Date.now()) {
    const a = await this.d.repo.agentByEnrollHash(sha256Hex(code));
    if (!a || a.tokenHash !== null || (a.enrollExpiresAt ?? 0) < now) throw new HirzError('unauthenticated');
    const t = token('hirz_agt_');
    await this.d.repo.updateAgent(a.id, {
      tokenHash: sha256Hex(t),
      enrollHash: null,
      enrollExpiresAt: null,
      version,
      platform,
      lastSeenAt: now,
    });
    return { agentId: a.id, token: t, signingKey: await this.signingPublicKey() };
  }

  /** `Bearer hirz_agt_…` → agent; refreshes last-seen at most once a minute. */
  async agentAuth(header: string, now = Date.now()): Promise<{ agentId: string; networkId: string } | null> {
    const m = /^Bearer (\S+)$/.exec(header);
    if (!m || !AGENT_TOKEN_RE.test(m[1]!)) return null;
    const a = await this.d.repo.agentByTokenHash(sha256Hex(m[1]!));
    if (!a) return null;
    if (!a.lastSeenAt || now - a.lastSeenAt > SEEN_EVERY_MS)
      await this.d.repo.updateAgent(a.id, { lastSeenAt: now });
    return { agentId: a.id, networkId: a.networkId };
  }

  /** Signed scan instructions (ADR 0024). No consent → no targets. */
  async config(
    agentId: string,
    networkId: string,
    now = Date.now(),
  ): Promise<{ payload: string; sig: string }> {
    const n = await this.d.repo.network(networkId);
    const payload: AgentConfigPayload = {
      agentId,
      networkId,
      cidrs: n?.consentAt ? n.cidrs : [],
      ports: [...TOP_PORTS],
      scanIntervalMinutes: SCAN_INTERVAL_MINUTES,
      issuedAt: now,
      expiresAt: now + CONFIG_TTL_MS,
    };
    const text = JSON.stringify(payload);
    return { payload: text, sig: toBase64Url(await signDetached((await this.keys()).secretKey, text)) };
  }

  /** Ingest a scan. IPs outside the network's CIDRs are dropped. Returns new device ids. */
  /** `sourceIp`: the address the agent connected from (req.ip), kept only when it is a public IPv4. */
  async report(agentId: string, networkId: string, r: AgentReport, now = Date.now(), sourceIp?: string) {
    if (r.networkId !== networkId) throw new HirzError('forbidden');
    const n = await this.d.repo.network(networkId);
    if (!n?.consentAt) throw new HirzError('conflict');
    const existing = new Map((await this.d.repo.devices([n.id])).map((d) => [d.keyBidx, d]));
    const fresh: NetDeviceRow[] = [];
    let dropped = 0;
    const seen = new Set<string>();
    for (const dev of r.devices) {
      if (!ipInCidrs(dev.ip, n.cidrs)) {
        dropped++;
        continue;
      }
      const mac = dev.mac?.toLowerCase();
      const key = await blindIndex(this.d.bidxKey, `net.device:${n.id}`, mac ?? `ip:${dev.ip}`);
      if (seen.has(key)) continue;
      seen.add(key);
      const ports = [...new Set(dev.openPorts)].sort((a, b) => a - b);
      const cur = existing.get(key);
      if (cur) {
        await this.d.repo.updateDevice(cur.id, {
          ip: dev.ip,
          openPorts: ports,
          lastSeen: now,
          ...(dev.hostname
            ? {
                hostnameEnc: Buffer.from(
                  await encrypt(this.d.settingsKey, dev.hostname, deviceAad(cur.id, 'hostname_enc')),
                ),
              }
            : {}),
        });
        continue;
      }
      const id = newId('ndv');
      fresh.push({
        id,
        networkId: n.id,
        keyBidx: key,
        macEnc: mac ? Buffer.from(await encrypt(this.d.settingsKey, mac, deviceAad(id, 'mac_enc'))) : null,
        ip: dev.ip,
        hostnameEnc: dev.hostname
          ? Buffer.from(await encrypt(this.d.settingsKey, dev.hostname, deviceAad(id, 'hostname_enc')))
          : null,
        vendor: null,
        openPorts: ports,
        trusted: null,
        firstSeen: now,
        lastSeen: now,
      });
    }
    await this.d.repo.insertDevices(fresh);
    // Router facts (2.6b): only a gateway inside the network, only mappings to clients inside it.
    if (r.router && ipInCidrs(r.router.ip, n.cidrs)) {
      const stored: StoredRouter = {
        ...r.router,
        mappings: r.router.mappings.filter((m) => ipInCidrs(m.internalClient, n.cidrs)),
        dnsServers: r.dnsServers ?? [],
        at: now,
      };
      await this.d.repo.updateNetwork(n.id, { routerEnc: await this.seal(n, 'router_enc', stored) });
    }
    // Wi-Fi the agent's computer is on (2.6c): the SSID can be personal, so it is sealed too.
    if (r.wifi) {
      const w: StoredWifi = { ...r.wifi, at: now };
      await this.d.repo.updateNetwork(n.id, { wifiEnc: await this.seal(n, 'wifi_enc', w) });
    }
    // The home's public address (2.6d), as seen by this server. Personal data (rough location): sealed.
    if (sourceIp && isPublicV4(sourceIp)) {
      const p: StoredPublic = { ip: unmapV4(sourceIp), at: now };
      await this.d.repo.updateNetwork(n.id, { publicEnc: await this.seal(n, 'public_enc', p) });
    }
    const baseline = n.baselineAt === null;
    if (baseline) await this.d.repo.updateNetwork(n.id, { baselineAt: now });
    await this.d.repo.updateAgent(agentId, {
      lastReportAt: now,
      lastSeenAt: now,
      offlineNotifiedAt: null,
      ...(r.version ? { version: r.version } : {}),
    });
    // The first report is the baseline: nothing in it is "new" (ADR 0024).
    if (!baseline && fresh.length)
      await this.d.notify?.(
        await this.viewers(n),
        'new_device',
        `${n.id}:${fresh.map((f) => f.id).join(',')}`,
      );
    return { added: fresh.length, dropped, baseline };
  }

  // ---- Findings and jobs ----

  async facts(userId: string, now = Date.now()): Promise<NetworkFacts> {
    const nets = (await this.visible(userId)).filter((n) => n.consentAt && n.baselineAt);
    const ids = nets.map((n) => n.id);
    const [devices, agents] = await Promise.all([this.d.repo.devices(ids), this.d.repo.agentsFor(ids)]);
    const routerSettings: NetworkFacts['routerSettings'] = nets.map((n) => ({
      networkId: n.id,
      label: n.name,
      remoteAdmin: n.routerRemoteAdmin,
      autoUpdate: n.routerAutoUpdate,
      firmwareUpdatedAt: n.routerFirmwareAt,
    }));
    const routers: NetworkFacts['routers'] = [];
    const wifi: NetworkFacts['wifi'] = [];
    const lists = this.d.lists;
    for (const n of nets) {
      const r = await this.routerOf(n);
      if (r)
        routers.push({
          networkId: n.id,
          label: n.name,
          upnp: r.upnp,
          openMappings: r.mappings.filter((m) => m.enabled).length,
        });
      let iotDevices = 0;
      if (lists)
        for (const d of devices.filter((x) => x.networkId === n.id)) {
          const { vendor } = await this.vendorOf(d, await this.open(d.macEnc, d.id, 'mac_enc'));
          if (lists.isIot(vendor)) iotDevices++;
        }
      wifi.push({
        networkId: n.id,
        label: n.name,
        security: this.effectiveSecurity(n, await this.wifiOf(n)),
        wps: n.wifiWps,
        guestNetwork: n.wifiGuest,
        defaultPasswordRisk: !!lists?.defaultPasswordRisk(r?.manufacturer),
        iotDevices,
      });
    }
    return {
      routers,
      routerSettings,
      wifi,
      networks: nets.length,
      devices: devices.map((d) => ({
        id: d.id,
        label: d.ip,
        trusted: d.trusted,
        riskyPorts: riskyPorts(d.openPorts),
      })),
      agentsOffline: agents
        .filter((a) => this.agentApi(a, now).offline)
        .map((a) => ({ id: a.id, label: a.name })),
    };
  }

  /** Notify once per offline episode; the flag clears on the next report. */
  async checkOffline(now = Date.now()): Promise<number> {
    let n = 0;
    for (const a of await this.d.repo.enrolledAgents()) {
      if (a.offlineNotifiedAt || !this.agentApi(a, now).offline) continue;
      const net = await this.d.repo.network(a.networkId);
      if (!net?.consentAt) continue;
      await this.d.repo.updateAgent(a.id, { offlineNotifiedAt: now });
      await this.d.notify?.(await this.viewers(net), 'agent_offline', `${a.id}:${now}`);
      n++;
    }
    return n;
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_AGENT_OFFLINE]: async () => void (await this.checkOffline()),
  };

  readonly schedules: Schedule[] = [
    async (now) => [
      { kind: JOB_AGENT_OFFLINE, payload: {}, dedupeKey: `${JOB_AGENT_OFFLINE}:h${Math.floor(now / HOUR)}` },
    ],
  ];
}
