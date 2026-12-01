import http from 'node:http';
import https from 'node:https';
import { EgressError } from './transport.ts';

/**
 * Transport to the operator's read-only Docker socket proxy (ADR 0031). Unlike the internet transport it
 * may reach a private address, but only the one URL from HIRZ_DOCKER_PROXY_URL, only with GET, only the
 * read paths below, and never following redirects.
 */
export type DockerTransport = (path: string) => Promise<{ status: number; body: Buffer }>;

/** The only Docker API reads Hirz makes. */
export const DOCKER_PATH_RE =
  /^\/(?:version|containers\/json|containers\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\/json|images\/json)$/;

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;

export function dockerTransport(baseUrl: string): DockerTransport {
  const base = new URL(baseUrl);
  const host = base.hostname;
  const lib = base.protocol === 'https:' ? https : http;
  return (path) =>
    new Promise((resolve, reject) => {
      const fail = (code: 'timeout' | 'too_large' | 'redirect' | 'network') =>
        reject(new EgressError(code, 'docker_proxy', host));
      const url = new URL(base.pathname.replace(/\/+$/, '') + path, base);
      const req = lib.request(
        url,
        { method: 'GET', agent: false, timeout: TIMEOUT_MS, headers: { accept: 'application/json' } },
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
          res.on('end', () => resolve({ status, body: Buffer.concat(chunks) }));
          res.on('error', () => fail('network'));
        },
      );
      req.on('timeout', () => {
        req.destroy();
        fail('timeout');
      });
      req.on('error', () => fail('network'));
      req.end();
    });
}
