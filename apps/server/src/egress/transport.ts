import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { isBlockedAddress } from './address.ts';

export type EgressErrorCode =
  | 'egress_disabled'
  | 'provider_unknown'
  | 'provider_disabled'
  | 'scheme_not_allowed'
  | 'host_not_allowed'
  | 'credentials_in_url'
  | 'blocked_address'
  | 'dns_failed'
  | 'timeout'
  | 'too_large'
  | 'redirect'
  | 'network';

/**
 * Outbound failure. The message names only the provider and host — never path, query or headers
 * (bot tokens live in Telegram paths, API keys in HIBP headers).
 */
export class EgressError extends Error {
  readonly code: EgressErrorCode;
  readonly provider: string;
  readonly host: string;
  constructor(code: EgressErrorCode, provider: string, host: string) {
    super(`egress ${code} (provider=${provider}, host=${host})`);
    this.name = 'EgressError';
    this.code = code;
    this.provider = provider;
    this.host = host;
  }
}

export interface TransportRequest {
  provider: string;
  url: URL;
  method: 'GET' | 'POST' | 'PUT';
  headers: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs: number;
  maxBytes: number;
}

export interface TransportResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export interface NodeTransportOptions {
  /** Address predicate; tests may override it to reach a local server. Production uses the default. */
  isBlocked?: (ip: string) => boolean;
  /** DNS resolver (tests). */
  resolve?: typeof dnsLookup;
}

/**
 * Real transport over node:http(s). The DNS lookup runs at connect time and rejects blocked addresses,
 * so a hostname can't be validated against one address and connect to another (DNS rebinding).
 */
export function nodeTransport(opts: NodeTransportOptions = {}): Transport {
  const blocked = opts.isBlocked ?? isBlockedAddress;
  const resolve = opts.resolve ?? dnsLookup;

  return (req) =>
    new Promise<TransportResponse>((resolvePromise, reject) => {
      const host = req.url.hostname.replace(/^\[|\]$/g, '');
      const fail = (code: EgressErrorCode) => reject(new EgressError(code, req.provider, host));

      if (isIP(host) && blocked(host)) return fail('blocked_address');

      let blockedHit = false;
      const lookup: LookupFunction = (hostname, options, cb) => {
        resolve(hostname, { ...options, all: true }, (err, addresses) => {
          if (err) return cb(err, '', 4);
          const list = (addresses as unknown as LookupAddress[]).filter((a) => !blocked(a.address));
          if (list.length !== (addresses as unknown as LookupAddress[]).length || list.length === 0) {
            // Refuse the host entirely if any record is private: mixed answers are a rebinding smell.
            blockedHit = true;
            const e = Object.assign(new Error('blocked address'), { code: 'EHIRZBLOCKED' });
            return cb(e, '', 4);
          }
          if (options.all) return cb(null, list);
          cb(null, list[0]!.address, list[0]!.family);
        });
      };

      const lib = req.url.protocol === 'https:' ? https : http;
      const r = lib.request(
        req.url,
        {
          method: req.method,
          headers: req.headers,
          lookup,
          agent: false,
          timeout: req.timeoutMs,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            res.resume();
            return fail('redirect');
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > req.maxBytes) {
              r.destroy();
              return fail('too_large');
            }
            chunks.push(c);
          });
          res.on('end', () => {
            const headers: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers)) {
              if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
            }
            resolvePromise({ status, headers, body: Buffer.concat(chunks) });
          });
          res.on('error', () => fail('network'));
        },
      );
      const deadline = setTimeout(() => {
        r.destroy();
        fail('timeout');
      }, req.timeoutMs);
      r.on('close', () => clearTimeout(deadline));
      r.on('timeout', () => {
        r.destroy();
        fail('timeout');
      });
      r.on('error', (e: NodeJS.ErrnoException) => {
        if (blockedHit) return fail('blocked_address');
        if (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') return fail('dns_failed');
        fail('network');
      });
      if (req.body !== undefined) r.write(req.body);
      r.end();
    });
}
