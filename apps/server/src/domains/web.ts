import type { DomainChecks } from '@hirz/shared';
import type { Egress } from '../egress/egress.ts';

/** RDAP, TLS and HTTPS checks of an owned domain (ADR 0025 amendment 2.7b). */

type Web = NonNullable<DomainChecks['web']>;
const BOOTSTRAP = 'https://data.iana.org/rdap/dns.json';
const DAY = 86_400_000;

/** IANA bootstrap (RFC 9224): TLD → RDAP base URLs. */
export function parseBootstrap(json: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const services = (json as { services?: unknown }).services;
  if (!Array.isArray(services)) return out;
  for (const s of services) {
    if (!Array.isArray(s) || !Array.isArray(s[0]) || !Array.isArray(s[1])) continue;
    const base = (s[1] as unknown[]).find(
      (u): u is string => typeof u === 'string' && u.startsWith('https://'),
    );
    if (!base) continue;
    for (const tld of s[0] as unknown[]) if (typeof tld === 'string') out.set(tld.toLowerCase(), base);
  }
  return out;
}

/** Expiry and transfer lock from an RDAP domain object (RFC 9083). */
export function parseRdap(json: unknown): NonNullable<Web['rdap']> {
  const o = json as { events?: unknown; status?: unknown };
  const events = Array.isArray(o.events)
    ? (o.events as { eventAction?: unknown; eventDate?: unknown }[])
    : [];
  const exp = events.find((e) => e.eventAction === 'expiration' && typeof e.eventDate === 'string');
  const at = exp ? Date.parse(exp.eventDate as string) : NaN;
  const status = Array.isArray(o.status) ? o.status.filter((s): s is string => typeof s === 'string') : null;
  return {
    expiresAt: Number.isFinite(at) ? at : null,
    transferLock: status
      ? status.some((s) => /^(client|server) ?transfer ?prohibited$/i.test(s.replace(/_/g, ' ')))
      : null,
  };
}

/** `mode:` from an MTA-STS policy file (RFC 8461). */
export function parseMtaStsPolicy(text: string): Web['mtaStsMode'] {
  if (!/^version:\s*STSv1\s*$/im.test(text)) return 'missing';
  const mode = /^mode:\s*(enforce|testing|none)\s*$/im.exec(text)?.[1]?.toLowerCase();
  return (mode as 'enforce' | 'testing' | 'none' | undefined) ?? 'missing';
}

export class WebChecks {
  private bootstrap: { at: number; map: Map<string, string> } | undefined;
  private readonly egress: Egress;
  constructor(egress: Egress) {
    this.egress = egress;
  }

  private async rdapBase(tld: string, now: number): Promise<string | null> {
    if (!this.bootstrap || now - this.bootstrap.at > DAY) {
      const res = await this.egress.request('rdap', BOOTSTRAP, { maxBytes: 1024 * 1024 });
      if (res.status !== 200) return null;
      this.bootstrap = { at: now, map: parseBootstrap(JSON.parse(res.body.toString('utf8'))) };
    }
    return this.bootstrap.map.get(tld) ?? null;
  }

  async rdap(name: string, now: number): Promise<Web['rdap']> {
    try {
      const base = await this.rdapBase(name.slice(name.lastIndexOf('.') + 1), now);
      if (!base) return null;
      const url = new URL(`domain/${encodeURIComponent(name)}`, base.endsWith('/') ? base : `${base}/`);
      const res = await this.egress.request('rdap', url, {
        headers: { accept: 'application/rdap+json, application/json' },
        maxBytes: 512 * 1024,
      });
      if (res.status !== 200) return null;
      return parseRdap(JSON.parse(res.body.toString('utf8')));
    } catch {
      return null;
    }
  }

  private async get(url: string) {
    try {
      return await this.egress.request('domain_checks', url, { maxBytes: 64 * 1024, timeoutMs: 8000 });
    } catch {
      return null;
    }
  }

  /** TLS for the hosts that have addresses; HSTS and security.txt on the first one; MTA-STS policy. */
  async web(
    name: string,
    webHosts: string[],
    mtaStsTxt: boolean,
    rdapOn: boolean,
    now: number,
  ): Promise<Web> {
    const tls = (
      await Promise.all(webHosts.map((h) => this.egress.tls('domain_checks', h).catch(() => null)))
    ).filter((t) => t !== null);
    const site = tls.find((t) => t.valid)?.host;
    let hsts: boolean | null = null;
    let securityTxt: boolean | null = null;
    if (site) {
      const home = await this.get(`https://${site}/`);
      if (home) {
        const v = home.headers['strict-transport-security'] ?? '';
        const age = Number(/max-age\s*=\s*"?(\d+)/i.exec(v)?.[1] ?? 0);
        hsts = age >= 15_552_000; // ≥ 180 days
      }
      const sec = await this.get(`https://${site}/.well-known/security.txt`);
      if (sec) securityTxt = sec.status === 200 && /^contact:/im.test(sec.body.toString('utf8'));
    }
    let mtaStsMode: Web['mtaStsMode'] = null;
    if (mtaStsTxt) {
      const pol = await this.get(`https://mta-sts.${name}/.well-known/mta-sts.txt`);
      if (pol) mtaStsMode = pol.status === 200 ? parseMtaStsPolicy(pol.body.toString('utf8')) : 'missing';
    }
    return {
      rdap: rdapOn ? await this.rdap(name, now) : null,
      tls: tls.map((t) => ({
        host: t.host,
        valid: t.valid,
        error: t.error,
        validTo: t.validTo,
        protocol: t.protocol,
      })),
      hsts,
      securityTxt,
      mtaStsMode,
    };
  }
}
