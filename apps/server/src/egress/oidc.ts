import http from 'node:http';
import https from 'node:https';
import { EgressError } from './transport.ts';

/**
 * Transport to the operator's OIDC provider (ADR 0038). Like the Docker proxy transport (ADR 0031) it may
 * reach a private address, since Authelia, Authentik or Keycloak usually live on the same LAN, but only
 * the issuer's origin and the endpoint origins its discovery document names (`allow`), only GET and POST,
 * never following redirects, with a timeout and a size cap.
 */
export interface OidcFetch {
  (url: string, init: OidcFetchInit): Promise<Response>;
  /** Permit one more origin (an endpoint from the issuer's own discovery document). */
  allow(url: string): void;
}
export interface OidcFetchInit {
  method?: string;
  headers?: Record<string, string> | Headers | [string, string][];
  body?: unknown;
  signal?: AbortSignal | null;
}
/** Low-level request; injectable for tests. */
export type OidcSend = (
  url: URL,
  req: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ status: number; headers: Record<string, string>; body: Buffer }>;

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 1024 * 1024;

const nodeSend: OidcSend = (url, r) =>
  new Promise((resolve, reject) => {
    const fail = (code: 'timeout' | 'too_large' | 'redirect' | 'network') =>
      reject(new EgressError(code, 'oidc', url.hostname));
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      { method: r.method, agent: false, timeout: TIMEOUT_MS, headers: r.headers },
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
          if (size > MAX_BYTES) {
            req.destroy();
            return fail('too_large');
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') headers[k] = v;
          resolve({ status, headers, body: Buffer.concat(chunks) });
        });
        res.on('error', () => fail('network'));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      fail('timeout');
    });
    req.on('error', () => fail('network'));
    if (r.body !== undefined) req.write(r.body);
    req.end();
  });

function plainHeaders(h: OidcFetchInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  const entries = h instanceof Headers ? [...h.entries()] : Array.isArray(h) ? h : Object.entries(h);
  for (const [k, v] of entries) out[k.toLowerCase()] = v;
  return out;
}

export function oidcFetch(issuer: string, send: OidcSend = nodeSend): OidcFetch {
  const base = new URL(issuer);
  const origins = new Set([base.origin]);
  const fetchFn = (async (url: string, init: OidcFetchInit) => {
    const u = new URL(url);
    const method = (init.method ?? 'GET').toUpperCase();
    // Same scheme as the issuer: an https issuer never talks to a plain-http endpoint.
    if (u.username || u.password) throw new EgressError('credentials_in_url', 'oidc', u.hostname);
    if (u.protocol !== base.protocol) throw new EgressError('scheme_not_allowed', 'oidc', u.hostname);
    if (!origins.has(u.origin)) throw new EgressError('host_not_allowed', 'oidc', u.hostname);
    if (method !== 'GET' && method !== 'POST')
      throw new EgressError('scheme_not_allowed', 'oidc', u.hostname);
    let body: string | undefined;
    if (init.body !== undefined && init.body !== null) {
      if (typeof init.body === 'string') body = init.body;
      else if (init.body instanceof URLSearchParams) body = init.body.toString();
      else throw new EgressError('scheme_not_allowed', 'oidc', u.hostname);
    }
    const headers = plainHeaders(init.headers);
    if (body !== undefined) headers['content-length'] = String(Buffer.byteLength(body));
    const res = await send(u, { method, headers, body });
    return new Response(res.status === 204 ? null : new Uint8Array(res.body), {
      status: res.status,
      headers: res.headers,
    });
  }) as OidcFetch;
  fetchFn.allow = (url: string) => {
    const u = new URL(url);
    if (u.protocol === base.protocol) origins.add(u.origin);
  };
  return fetchFn;
}
