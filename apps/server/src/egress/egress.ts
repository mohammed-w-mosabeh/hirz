import { isIP } from 'node:net';
import {
  isPublicV4,
  providerDef,
  type PluginProviderId,
  type ProviderDef,
  type ProviderId,
} from '@hirz/shared';
import type { ProvidersRepo } from '../repos/providers.ts';
import { systemDns, type DnsAnswer, type DnsBackend, type DnsType } from './dns.ts';
import { tcpProbe, type TcpProbe } from './tcp-probe.ts';
import { tlsProbe, type TlsInfo, type TlsProbe } from './tls-probe.ts';
import { EgressError, nodeTransport, type Transport, type TransportResponse } from './transport.ts';
import { DOCKER_PATH_RE, dockerTransport, type DockerTransport } from './docker.ts';

export { EgressError } from './transport.ts';
export const HIRZ_USER_AGENT = 'Hirz/0.0.1 (+https://github.com/mohammed-w-mosabeh/hirz)';

export interface EgressRequest {
  method?: 'GET' | 'POST' | 'PUT';
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface EgressLogger {
  debug(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

export interface EgressOptions {
  providers: ProvidersRepo;
  /** False disables all outbound traffic (demo mode). */
  enabled: boolean;
  transport?: Transport;
  /** TCP connect probe for the outside check (tests replace it so nothing leaves the machine). */
  tcpProbe?: TcpProbe;
  /** DNS backend for the domain checks (tests replace it). */
  dns?: DnsBackend;
  /** TLS certificate probe for the domain checks (tests replace it). */
  tlsProbe?: TlsProbe;
  /** HIRZ_DOCKER_PROXY_URL (ADR 0031); absent = no Docker access at all. */
  dockerProxyUrl?: string;
  /** Docker proxy transport (tests replace it). */
  docker?: DockerTransport;
  log?: EgressLogger;
  /** Provider plugins (ADR 0044): looked up after the built-in registry. */
  plugins?: { def(id: string): ProviderDef | undefined };
}

/** A built-in provider, or `plugin:<id>`. */
export type EgressProviderId = ProviderId | PluginProviderId;

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const MAX_BYTES_LIMIT = 32 * 1024 * 1024;

/**
 * The only way the server talks to the outside world (ADR 0009). Checks the provider registry and the
 * admin's settings, then hands off to a transport that enforces SSRF rules at connect time.
 */
export class Egress {
  readonly enabled: boolean;
  private readonly providers: ProvidersRepo;
  private readonly transport: Transport;
  private readonly probe: TcpProbe;
  private readonly dnsBackend: DnsBackend;
  private readonly tlsBackend: TlsProbe;
  private readonly dockerBackend: DockerTransport | undefined;
  /** Set by buildApp to the Fastify logger (which redacts secrets). */
  log: EgressLogger | undefined;
  private readonly plugins: EgressOptions['plugins'];

  constructor(opts: EgressOptions) {
    this.enabled = opts.enabled;
    this.providers = opts.providers;
    this.transport = opts.transport ?? nodeTransport();
    this.probe = opts.tcpProbe ?? tcpProbe;
    this.dnsBackend = opts.dns ?? systemDns();
    this.tlsBackend = opts.tlsProbe ?? tlsProbe;
    this.dockerBackend = opts.dockerProxyUrl
      ? (opts.docker ?? dockerTransport(opts.dockerProxyUrl))
      : undefined;
    this.log = opts.log;
    this.plugins = opts.plugins;
  }

  private def(provider: string): ProviderDef | undefined {
    return providerDef(provider) ?? this.plugins?.def(provider);
  }

  /**
   * TCP connect probe of one public IPv4 (ADR 0024 amendment 2.6e). Same gates as HTTP: the kill switch
   * and the provider setting; the target must be globally routable, never a private or special address.
   */
  async tcpProbe(provider: 'outside_check', ip: string, ports: readonly number[]): Promise<number[]> {
    if (!this.enabled) throw new EgressError('egress_disabled', provider, '(ip)');
    const setting = await this.providers.get(provider);
    if (!setting?.enabled) throw new EgressError('provider_disabled', provider, '(ip)');
    if (!isPublicV4(ip)) throw new EgressError('blocked_address', provider, '(ip)');
    return this.probe(ip, ports);
  }

  /** DNS lookup for the domain checks (ADR 0025): kill switch and provider setting, like HTTP. */
  async dns(provider: 'domain_checks' | 'lookalike_watch', name: string, type: DnsType): Promise<DnsAnswer> {
    if (!this.enabled) throw new EgressError('egress_disabled', provider, name);
    const setting = await this.providers.get(provider);
    if (!setting?.enabled) throw new EgressError('provider_disabled', provider, name);
    return this.dnsBackend(name, type);
  }

  /** TLS certificate of `host`:443 (ADR 0025 amendment 2.7b); null when unreachable or blocked. */
  async tls(provider: 'domain_checks', host: string): Promise<TlsInfo | null> {
    await this.authorize(provider, `https://${host}/`);
    return this.tlsBackend(host);
  }

  /** Whether HIRZ_DOCKER_PROXY_URL is set. */
  get dockerConfigured(): boolean {
    return this.dockerBackend !== undefined;
  }

  /**
   * GET one allowlisted Docker API path through the read-only socket proxy (ADR 0031). Kill switch and
   * provider setting apply; the address is the operator's, never user input. Returns parsed JSON.
   */
  async docker<T = unknown>(path: string): Promise<{ status: number; data: T | undefined }> {
    const provider = 'docker_proxy';
    if (!this.dockerBackend) throw new EgressError('provider_disabled', provider, '(unset)');
    if (!this.enabled) throw new EgressError('egress_disabled', provider, '(docker)');
    const setting = await this.providers.get(provider);
    if (!setting?.enabled) throw new EgressError('provider_disabled', provider, '(docker)');
    if (!DOCKER_PATH_RE.test(path)) throw new EgressError('host_not_allowed', provider, '(path)');
    try {
      const res = await this.dockerBackend(path);
      await this.providers.recordUse(provider, res.status >= 400 ? `http_${res.status}` : null);
      let data: T | undefined;
      if (res.status >= 200 && res.status < 300) {
        try {
          data = JSON.parse(res.body.toString('utf8')) as T;
        } catch {
          data = undefined;
        }
      }
      return { status: res.status, data };
    } catch (e) {
      const code = e instanceof EgressError ? e.code : 'network';
      await this.providers.recordUse(provider, code);
      this.log?.warn({ provider, code }, 'docker proxy failed');
      throw e instanceof EgressError ? e : new EgressError('network', provider, '(docker)');
    }
  }

  /** Throws EgressError if the request may not be made; resolves with the parsed URL otherwise. */
  async authorize(provider: EgressProviderId, target: string | URL): Promise<URL> {
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      throw new EgressError('host_not_allowed', provider, '(invalid)');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!this.enabled) throw new EgressError('egress_disabled', provider, host);
    const def = this.def(provider);
    if (!def) throw new EgressError('provider_unknown', provider, host);
    const setting = await this.providers.get(provider);
    if (!setting?.enabled) throw new EgressError('provider_disabled', provider, host);

    const schemes = def.userHost ? ['https:', 'http:'] : ['https:'];
    if (!schemes.includes(url.protocol)) throw new EgressError('scheme_not_allowed', provider, host);
    if (url.username || url.password) throw new EgressError('credentials_in_url', provider, host);
    if (!def.userHost) {
      if (!def.hosts.includes(host) || (url.port !== '' && url.port !== '443')) {
        throw new EgressError('host_not_allowed', provider, host);
      }
    } else if (!isIP(host) && !host.includes('.')) {
      // Single-label names (e.g. "router", "localhost") resolve via local search domains only.
      throw new EgressError('host_not_allowed', provider, host);
    }
    return url;
  }

  async request(
    provider: EgressProviderId,
    target: string | URL,
    req: EgressRequest = {},
  ): Promise<TransportResponse> {
    const url = await this.authorize(provider, target);
    const host = url.hostname;
    try {
      const res = await this.transport({
        provider,
        url,
        method: req.method ?? 'GET',
        headers: { ...req.headers, 'user-agent': HIRZ_USER_AGENT },
        body: req.body,
        timeoutMs: req.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBytes: Math.min(req.maxBytes ?? DEFAULT_MAX_BYTES, MAX_BYTES_LIMIT),
      });
      await this.providers.recordUse(provider, res.status >= 400 ? `http_${res.status}` : null);
      this.log?.debug({ provider, host, status: res.status }, 'egress');
      return res;
    } catch (e) {
      const code = e instanceof EgressError ? e.code : 'network';
      await this.providers.recordUse(provider, code);
      this.log?.warn({ provider, host, code }, 'egress failed');
      throw e instanceof EgressError ? e : new EgressError('network', provider, host);
    }
  }

  /** Convenience: request + JSON parse. Non-2xx statuses are returned, not thrown. */
  async json<T = unknown>(
    provider: EgressProviderId,
    target: string | URL,
    req: EgressRequest = {},
  ): Promise<{ status: number; headers: Record<string, string>; data: T | undefined }> {
    const res = await this.request(provider, target, {
      ...req,
      headers: { accept: 'application/json', ...req.headers },
    });
    let data: T | undefined;
    if (res.status >= 200 && res.status < 300 && res.body.length) {
      try {
        data = JSON.parse(res.body.toString('utf8')) as T;
      } catch {
        data = undefined;
      }
    }
    return { status: res.status, headers: res.headers, data };
  }

  /** The provider's API key, or the key of the provider it shares one with (ADR 0023). */
  apiKey(provider: EgressProviderId): Promise<string | undefined> {
    const def = this.def(provider);
    return this.providers.apiKey(def && 'keyFrom' in def && def.keyFrom ? def.keyFrom : provider);
  }
}
