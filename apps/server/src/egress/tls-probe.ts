import { lookup } from 'node:dns/promises';
import tls from 'node:tls';
import { isBlockedAddress } from './address.ts';

/** TLS handshake to a host's port 443 to read its certificate (ADR 0025 amendment 2.7b). */

export interface TlsInfo {
  host: string;
  /** Chain valid and the name matches. */
  valid: boolean;
  /** OpenSSL / hostname error code when not valid. */
  error: string | null;
  validTo: number | null;
  protocol: string | null;
}
export type TlsProbe = (host: string) => Promise<TlsInfo | null>;

const TIMEOUT_MS = 8000;

/** Resolve, refuse blocked addresses (same SSRF rules as HTTP egress), handshake with SNI. */
export const tlsProbe: TlsProbe = async (host) => {
  let ip: string;
  try {
    const addrs = await lookup(host, { all: true });
    const ok = addrs.find((a) => !isBlockedAddress(a.address));
    if (!ok) return null;
    ip = ok.address;
  } catch {
    return null;
  }
  return new Promise((resolve) => {
    const sock = tls.connect({
      host: ip,
      port: 443,
      servername: host,
      rejectUnauthorized: false,
      timeout: TIMEOUT_MS,
    });
    const finish = (v: TlsInfo | null) => {
      sock.destroy();
      resolve(v);
    };
    sock.once('timeout', () => finish(null));
    sock.once('error', () => finish(null));
    sock.once('secureConnect', () => {
      const cert = sock.getPeerCertificate();
      const nameError =
        cert && Object.keys(cert).length ? tls.checkServerIdentity(host, cert) : new Error('no cert');
      const chainError = sock.authorized ? null : String(sock.authorizationError ?? 'UNKNOWN');
      const error = chainError ?? (nameError ? 'HOSTNAME_MISMATCH' : null);
      const to = cert?.valid_to ? Date.parse(cert.valid_to) : NaN;
      finish({
        host,
        valid: error === null,
        error,
        validTo: Number.isFinite(to) ? to : null,
        protocol: sock.getProtocol() ?? null,
      });
    });
  });
};
