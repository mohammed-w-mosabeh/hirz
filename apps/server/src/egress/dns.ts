import dgram from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { getServers, Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * DNS lookups for the domain checks (ADR 0025), only through Egress.dns (ADR 0009). The operator's own
 * resolver answers; no DNS-over-HTTPS provider is involved.
 */

export type DnsType = 'A' | 'AAAA' | 'CNAME' | 'MX' | 'TXT' | 'CAA' | 'NS' | 'DS';
export type DnsAnswer =
  { status: 'ok'; records: string[] } | { status: 'nodata' } | { status: 'nxdomain' } | { status: 'error' };
export type DnsBackend = (name: string, type: DnsType) => Promise<DnsAnswer>;

const TIMEOUT_MS = 4000;

function fromError(e: unknown): DnsAnswer {
  const code = (e as { code?: string }).code;
  if (code === 'ENODATA') return { status: 'nodata' };
  if (code === 'ENOTFOUND') return { status: 'nxdomain' };
  return { status: 'error' };
}

/** Minimal wire-format query (only for DS, which node:dns can't ask for). Counts answers of `qtype`. */
export function buildQuery(name: string, qtype: number, id = randomBytes(2).readUInt16BE(0)): Buffer {
  const labels = name
    .replace(/\.$/, '')
    .split('.')
    .map((l) => {
      const b = Buffer.from(l, 'ascii');
      if (b.length < 1 || b.length > 63) throw new Error('bad label');
      return Buffer.concat([Buffer.from([b.length]), b]);
    });
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0x0100, 2); // RD
  header.writeUInt16BE(1, 4); // QDCOUNT
  const q = Buffer.alloc(4);
  q.writeUInt16BE(qtype, 0);
  q.writeUInt16BE(1, 2); // IN
  return Buffer.concat([header, ...labels, Buffer.from([0]), q]);
}

function skipName(msg: Buffer, off: number): number {
  for (let hops = 0; hops < 128; hops++) {
    if (off >= msg.length) throw new Error('truncated');
    const len = msg[off]!;
    if (len === 0) return off + 1;
    if ((len & 0xc0) === 0xc0) return off + 2;
    off += 1 + len;
  }
  throw new Error('name too long');
}

/** Parse a response to `buildQuery`: NXDOMAIN, or the number of answers of `qtype`. */
export function parseResponse(msg: Buffer, id: number, qtype: number): DnsAnswer {
  if (msg.length < 12 || msg.readUInt16BE(0) !== id) return { status: 'error' };
  const flags = msg.readUInt16BE(2);
  const rcode = flags & 0x0f;
  if (rcode === 3) return { status: 'nxdomain' };
  if (rcode !== 0 || (flags & 0x0200) !== 0) return { status: 'error' }; // failure or truncated
  const qd = msg.readUInt16BE(4);
  const an = msg.readUInt16BE(6);
  try {
    let off = 12;
    for (let i = 0; i < qd; i++) off = skipName(msg, off) + 4;
    let count = 0;
    for (let i = 0; i < an; i++) {
      off = skipName(msg, off);
      const type = msg.readUInt16BE(off);
      const rdlen = msg.readUInt16BE(off + 8);
      off += 10 + rdlen;
      if (off > msg.length) return { status: 'error' };
      if (type === qtype) count++;
    }
    return count
      ? { status: 'ok', records: Array.from({ length: count }, () => 'ds') }
      : { status: 'nodata' };
  } catch {
    return { status: 'error' };
  }
}

async function rawQuery(name: string, qtype: number): Promise<DnsAnswer> {
  for (const server of getServers().slice(0, 2)) {
    const host = server.replace(/^\[|\]:\d+$|\]$/g, '').replace(/:53$/, '');
    const family = isIP(host);
    if (!family) continue;
    const id = randomBytes(2).readUInt16BE(0);
    const answer = await new Promise<DnsAnswer>((resolve) => {
      const sock = dgram.createSocket(family === 6 ? 'udp6' : 'udp4');
      const done = (a: DnsAnswer) => {
        clearTimeout(timer);
        sock.close();
        resolve(a);
      };
      const timer = setTimeout(() => done({ status: 'error' }), TIMEOUT_MS);
      sock.on('error', () => done({ status: 'error' }));
      sock.on('message', (msg, rinfo) => {
        if (rinfo.address === host || rinfo.address === `::ffff:${host}`) done(parseResponse(msg, id, qtype));
      });
      sock.send(buildQuery(name, qtype, id), 53, host);
    });
    if (answer.status !== 'error') return answer;
  }
  return { status: 'error' };
}

/** The system resolver behind a uniform answer shape. */
export function systemDns(): DnsBackend {
  const r = new Resolver({ timeout: TIMEOUT_MS, tries: 2 });
  return async (name, type) => {
    try {
      let records: string[];
      switch (type) {
        case 'A':
          records = await r.resolve4(name);
          break;
        case 'AAAA':
          records = await r.resolve6(name);
          break;
        case 'CNAME':
          records = await r.resolveCname(name);
          break;
        case 'NS':
          records = await r.resolveNs(name);
          break;
        case 'MX':
          records = (await r.resolveMx(name)).map((m) => `${m.priority} ${m.exchange}`);
          break;
        case 'TXT':
          records = (await r.resolveTxt(name)).map((chunks) => chunks.join(''));
          break;
        case 'CAA':
          records = (await r.resolveCaa(name)).map((c) => {
            const [tag, value] = Object.entries(c).find(([k]) => k !== 'critical') ?? ['', ''];
            return `${c.critical} ${tag} ${String(value)}`;
          });
          break;
        case 'DS':
          return await rawQuery(name, 43);
      }
      return records.length ? { status: 'ok', records } : { status: 'nodata' };
    } catch (e) {
      return fromError(e);
    }
  };
}
