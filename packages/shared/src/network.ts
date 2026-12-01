import { z } from 'zod';

/** Home network and agent API (PLAN §2.6, ADR 0024). */

/** Top ~100 TCP ports the agent scans (signed into its config; ADR 0024). */
export const TOP_PORTS = [
  7, 9, 13, 21, 22, 23, 25, 26, 37, 53, 79, 80, 81, 88, 106, 110, 111, 113, 119, 135, 139, 143, 144, 179, 199,
  389, 427, 443, 444, 445, 465, 513, 514, 515, 543, 544, 548, 554, 587, 631, 646, 873, 990, 993, 995, 1025,
  1026, 1027, 1028, 1029, 1080, 1110, 1433, 1720, 1723, 1755, 1883, 1900, 2000, 2001, 2049, 2121, 2375, 2717,
  3000, 3128, 3306, 3389, 3986, 4899, 5000, 5009, 5051, 5060, 5101, 5190, 5357, 5432, 5631, 5666, 5800, 5900,
  6000, 6001, 6379, 6646, 7070, 8000, 8008, 8009, 8080, 8081, 8443, 8888, 9100, 9999, 10000, 27017, 32768,
  49152,
] as const;

/** Services that shouldn't be open on a home LAN device (ADR 0024 `net_risky_port`). */
export const RISKY_PORTS: Readonly<Record<number, string>> = {
  21: 'ftp',
  23: 'telnet',
  139: 'netbios',
  445: 'smb',
  2375: 'docker',
  3306: 'mysql',
  3389: 'rdp',
  5432: 'postgres',
  5900: 'vnc',
  6379: 'redis',
  27017: 'mongodb',
};

export const MAX_CIDRS = 4;
/** Smallest allowed IPv4 prefix: /20 = 4096 addresses. */
export const MIN_V4_PREFIX = 20;
export const MIN_V6_PREFIX = 116;

const v4 = (s: string): number | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return null;
  return ((o[0]! << 24) | (o[1]! << 16) | (o[2]! << 8) | o[3]!) >>> 0;
};
const inV4 = (ip: number, base: number, bits: number) =>
  bits === 0 ? true : ip >>> (32 - bits) === base >>> (32 - bits);
const PRIVATE_V4: [number, number][] = [
  [v4('10.0.0.0')!, 8],
  [v4('172.16.0.0')!, 12],
  [v4('192.168.0.0')!, 16],
  [v4('100.64.0.0')!, 10],
];

/** Expand an IPv6 address to 8 hextets, or null. */
function v6(s: string): number[] | null {
  if (!/^[0-9a-f:]+$/i.test(s) || s.split('::').length > 2) return null;
  const [head, tail] = s.includes('::') ? s.split('::') : [s, undefined];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = tail === undefined ? 0 : 8 - h.length - t.length;
  if (fill < 0) return null;
  const parts = [...h, ...Array<string>(fill).fill('0'), ...t];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/i.test(p))) return null;
  return parts.map((p) => parseInt(p, 16));
}

export type CidrProblem = 'invalid' | 'public' | 'too_large' | 'host_bits';
export interface ParsedCidr {
  family: 4 | 6;
  prefix: number;
  /** Canonical text form. */
  cidr: string;
}

/** Special-purpose IPv4 blocks (RFC 6890 and friends): never a home's public address. */
const NON_PUBLIC_V4: [number, number][] = [
  ...PRIVATE_V4,
  [v4('0.0.0.0')!, 8],
  [v4('127.0.0.0')!, 8],
  [v4('169.254.0.0')!, 16],
  [v4('192.0.0.0')!, 24],
  [v4('192.0.2.0')!, 24],
  [v4('198.18.0.0')!, 15],
  [v4('198.51.100.0')!, 24],
  [v4('203.0.113.0')!, 24],
  [v4('224.0.0.0')!, 3], // multicast, reserved, broadcast
];
/** Strip an IPv4-mapped IPv6 prefix (`::ffff:1.2.3.4`). */
export const unmapV4 = (ip: string) => (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(ip) ? ip.slice(7) : ip);
/** A globally routable IPv4 address (ADR 0024 amendment 2.6d). IPv6 is not used as "the home's IP". */
export function isPublicV4(ip: string): boolean {
  const a = v4(unmapV4(ip));
  return a !== null && !NON_PUBLIC_V4.some(([b, bits]) => inV4(a, b, bits));
}

/** Parse and check a CIDR against the agent rules: private ranges only, bounded size, network address. */
export function checkCidr(raw: string): ParsedCidr | CidrProblem {
  const [addr, len, extra] = raw.trim().toLowerCase().split('/');
  if (!addr || len === undefined || extra !== undefined || !/^\d{1,3}$/.test(len)) return 'invalid';
  const prefix = Number(len);
  const a4 = v4(addr);
  if (a4 !== null) {
    if (prefix > 32) return 'invalid';
    if (!PRIVATE_V4.some(([b, bits]) => prefix >= bits && inV4(a4, b, bits))) return 'public';
    if (prefix < MIN_V4_PREFIX) return 'too_large';
    if (prefix < 32 && (a4 & ((1 << (32 - prefix)) - 1)) !== 0) return 'host_bits';
    return { family: 4, prefix, cidr: `${addr}/${prefix}` };
  }
  const a6 = v6(addr);
  if (!a6 || prefix > 128) return 'invalid';
  if ((a6[0]! & 0xfe00) !== 0xfc00 || prefix < 7) return 'public';
  if (prefix < MIN_V6_PREFIX) return 'too_large';
  for (let bit = prefix; bit < 128; bit++) if ((a6[bit >> 4]! >> (15 - (bit & 15))) & 1) return 'host_bits';
  return { family: 6, prefix, cidr: `${a6.map((x) => x.toString(16)).join(':')}/${prefix}` };
}

/** True when `ip` (v4 or v6 text) is inside one of `cidrs` (which passed `checkCidr`). */
export function ipInCidrs(ip: string, cidrs: readonly string[]): boolean {
  const a4 = v4(ip);
  const a6 = a4 === null ? v6(ip.toLowerCase()) : null;
  return cidrs.some((c) => {
    const p = checkCidr(c);
    if (typeof p === 'string') return false;
    const [base] = p.cidr.split('/');
    if (p.family === 4) return a4 !== null && inV4(a4, v4(base!)!, p.prefix);
    if (!a6) return false;
    const b = v6(base!)!;
    for (let bit = 0; bit < p.prefix; bit++) {
      const x = (a6[bit >> 4]! >> (15 - (bit & 15))) & 1;
      const y = (b[bit >> 4]! >> (15 - (bit & 15))) & 1;
      if (x !== y) return false;
    }
    return true;
  });
}

const ipText = z.string().max(45);
const port = z.number().int().min(0).max(65535);
/** Router facts from the gateway's UPnP IGD (ADR 0024 amendment 2.6b). */
export const routerSchema = z
  .object({
    ip: ipText,
    upnp: z.boolean(),
    manufacturer: z.string().max(120).optional(),
    model: z.string().max(120).optional(),
    name: z.string().max(120).optional(),
    /** The gateway's WAN address (GetExternalIPAddress). */
    externalIp: z.string().max(45).optional(),
    mappings: z
      .array(
        z
          .object({
            protocol: z.string().max(3),
            externalPort: port,
            internalClient: z.string().max(45),
            internalPort: port,
            description: z.string().max(120),
            enabled: z.boolean(),
          })
          .strict(),
      )
      .max(64),
  })
  .strict();
export type RouterFacts = z.infer<typeof routerSchema>;

const cidrList = z
  .array(z.string().max(64))
  .min(1)
  .max(MAX_CIDRS)
  .superRefine((list, ctx) => {
    list.forEach((c, i) => {
      const r = checkCidr(c);
      if (typeof r === 'string') ctx.addIssue({ code: 'custom', path: [i], message: r });
    });
  })
  .transform((list) => [...new Set(list.map((c) => (checkCidr(c) as ParsedCidr).cidr))]);

/** Wi-Fi settings (ADR 0024 amendment 2.6c). */
export const WIFI_SECURITY = ['wpa3', 'wpa2', 'wpa', 'wep', 'open', 'unknown'] as const;
export type WifiSecurity = (typeof WIFI_SECURITY)[number];
export const TRISTATE = ['yes', 'no', 'unknown'] as const;
export type Tristate = (typeof TRISTATE)[number];
/** What a manager says about the network; `guestNetwork` = this network is a guest/IoT network. */
export const wifiSettingsSchema = z
  .object({
    security: z.enum(WIFI_SECURITY),
    wps: z.enum(TRISTATE),
    guestNetwork: z.enum(TRISTATE),
  })
  .strict();
export type WifiSettings = z.infer<typeof wifiSettingsSchema>;
/** Wi-Fi the agent's computer is connected to, from nmcli. */
export const agentWifiSchema = z
  .object({ ssid: z.string().max(64), security: z.enum(WIFI_SECURITY) })
  .strict();

/** Router settings a manager enters by hand (ADR 0024 amendment 2.6d). */
export const routerSettingsSchema = z
  .object({
    /** Admin page reachable from the internet ("remote management"). */
    remoteAdmin: z.enum(TRISTATE),
    autoUpdate: z.enum(TRISTATE),
    /** When the firmware was last updated (ms, day precision is enough); null = don't know. */
    firmwareUpdatedAt: z.number().int().min(946_684_800_000).nullable(),
  })
  .strict();
export type RouterSettings = z.infer<typeof routerSettingsSchema>;

/** Check from outside (ADR 0024 amendment 2.6e). */
export const OUTSIDE_CODE_RE = /^hirz_out_net_[A-Za-z0-9_-]{1,40}\.[A-Za-z0-9_-]{43}$/;
/** Open from outside, these usually mean a router (or other device) admin interface. */
export const ADMIN_PORTS = [22, 23, 80, 443, 7547, 8080, 8443] as const;
export const OUTSIDE_SERVER_BLOCKS = [
  'disabled',
  'no_address',
  'server_inside',
  'mismatch',
  'needs_consent',
] as const;
export const outsideConsentSchema = z.object({ ip: z.string().max(45) }).strict();
export const outsideCodeSchema = z.object({ code: z.string(), target: z.string(), expiresAt: z.number() });
export const outsideTaskRequestSchema = z.object({ code: z.string().max(120) }).strict();
export const outsideResultSchema = z
  .object({
    code: z.string().max(120),
    openPorts: z.array(z.number().int().min(1).max(65535)).max(TOP_PORTS.length),
  })
  .strict();
export const outsideTaskSchema = z.object({
  networkId: z.string(),
  target: z.string(),
  ports: z.array(z.number()),
  expiresAt: z.number(),
});
export const outsideResultApiSchema = z.object({
  ip: z.string(),
  openPorts: z.array(z.number()),
  riskyPorts: z.array(z.number()),
  at: z.number(),
  via: z.enum(['server', 'manual']),
});

export const networkCreateSchema = z
  .object({ name: z.string().trim().min(1).max(80), cidrs: cidrList })
  .strict();
export const networkUpdateSchema = z
  .object({ name: z.string().trim().min(1).max(80).optional(), cidrs: cidrList.optional() })
  .strict();
export const networkConsentSchema = z.object({ confirm: z.literal(true) }).strict();
export const agentCreateSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();
export const deviceUpdateSchema = z.object({ trusted: z.boolean().nullable() }).strict();

export const agentSchema = z.object({
  id: z.string(),
  name: z.string(),
  enrolled: z.boolean(),
  version: z.string().nullable(),
  platform: z.string().nullable(),
  lastSeenAt: z.number().nullable(),
  lastReportAt: z.number().nullable(),
  offline: z.boolean(),
  createdAt: z.number(),
});
export type Agent = z.infer<typeof agentSchema>;

export const netDeviceSchema = z.object({
  id: z.string(),
  ip: z.string(),
  mac: z.string().nullable(),
  hostname: z.string().nullable(),
  vendor: z.string().nullable(),
  /** Locally administered (randomised) MAC: no vendor can be known. */
  privateMac: z.boolean(),
  openPorts: z.array(z.number()),
  riskyPorts: z.array(z.number()),
  trusted: z.boolean().nullable(),
  firstSeen: z.number(),
  lastSeen: z.number(),
});
export type NetDevice = z.infer<typeof netDeviceSchema>;

export const networkSchema = z.object({
  id: z.string(),
  ownerType: z.enum(['user', 'household']),
  name: z.string(),
  cidrs: z.array(z.string()),
  consentAt: z.number().nullable(),
  /** The caller can change it (owner, or household admin). */
  canManage: z.boolean(),
  agents: z.array(agentSchema),
  devices: z.array(netDeviceSchema),
  /** Latest router facts from the agent, if any. */
  router: routerSchema.extend({ dnsServers: z.array(z.string()), at: z.number() }).nullable(),
  routerSettings: routerSettingsSchema,
  /** The home's public IPv4 as seen by the server (agent connection) and by the router (UPnP). */
  publicIp: z
    .object({
      ip: z.string().nullable(),
      agentIp: z.string().nullable(),
      routerIp: z.string().nullable(),
      /** The router's WAN address isn't public: it sits behind an ISP modem or carrier-grade NAT. */
      doubleNat: z.boolean(),
      at: z.number(),
    })
    .nullable(),
  outside: z.object({
    /** The public address an outside check tests (null until one is known). */
    target: z.string().nullable(),
    /** The address a manager confirmed as the home's; checks need it to equal `target`. */
    consentIp: z.string().nullable(),
    /** Why the server can't run the check itself (null = it can). */
    serverBlocked: z.enum(OUTSIDE_SERVER_BLOCKS).nullable(),
    result: outsideResultApiSchema.nullable(),
  }),
  wifi: wifiSettingsSchema.extend({
    /** What the agent saw, if anything. */
    detected: agentWifiSchema.extend({ at: z.number() }).nullable(),
    /** Manual security if known, else the agent's. */
    effectiveSecurity: z.enum(WIFI_SECURITY),
  }),
  createdAt: z.number(),
});
export type Network = z.infer<typeof networkSchema>;
export const networkListSchema = z.object({ networks: z.array(networkSchema) });
export type NetworkList = z.infer<typeof networkListSchema>;
export const agentCreatedSchema = z.object({ agent: agentSchema, enrollCode: z.string() });

// ---- Agent API (Bearer hirz_agt_…) ----

export const AGENT_TOKEN_RE = /^hirz_agt_[A-Za-z0-9_-]{43}$/;
export const ENROLL_CODE_RE = /^hirz_agt_enroll_[A-Za-z0-9_-]{43}$/;

export const agentEnrollSchema = z
  .object({
    code: z.string().regex(ENROLL_CODE_RE),
    version: z.string().max(40),
    platform: z.string().max(40),
  })
  .strict();
export const agentEnrolledSchema = z.object({
  agentId: z.string(),
  token: z.string(),
  /** base64url Ed25519 public key that signs the agent's config. */
  signingKey: z.string(),
});

/** Signed config payload (JSON text in `payload`). */
export interface AgentConfigPayload {
  agentId: string;
  networkId: string;
  cidrs: string[];
  ports: number[];
  scanIntervalMinutes: number;
  issuedAt: number;
  expiresAt: number;
}
export const agentConfigSchema = z.object({ payload: z.string(), sig: z.string() });

export const agentReportSchema = z
  .object({
    networkId: z.string().max(64),
    startedAt: z.number().int().nonnegative(),
    finishedAt: z.number().int().nonnegative(),
    version: z.string().max(40).optional(),
    devices: z
      .array(
        z
          .object({
            ip: ipText,
            mac: z
              .string()
              .regex(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i)
              .optional(),
            hostname: z.string().max(200).optional(),
            openPorts: z.array(z.number().int().min(1).max(65535)).max(200),
          })
          .strict(),
      )
      .max(4096),
    router: routerSchema.optional(),
    dnsServers: z.array(ipText).max(4).optional(),
    wifi: agentWifiSchema.optional(),
  })
  .strict();
export type AgentReport = z.infer<typeof agentReportSchema>;
