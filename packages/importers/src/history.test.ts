import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { looksLikeAccount, parseHistory, type ImportError } from './index.ts';

/** Browser-history parsing (ADR 0029). Synthetic exports. */

const enc = (s: unknown) => new TextEncoder().encode(typeof s === 'string' ? s : JSON.stringify(s));
const code = async (p: Promise<unknown>) => p.then(() => null).catch((e: ImportError) => e.code);
const byHost = (r: Awaited<ReturnType<typeof parseHistory>>) =>
  Object.fromEntries(r.hosts.map((h) => [h.host, [h.visits, h.accountVisits]]));

/** A one-entry deflate zip, enough for the reader (CRC isn't checked). */
function zip(name: string, data: Uint8Array): Uint8Array {
  const comp = deflateRawSync(data);
  const n = new TextEncoder().encode(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(comp.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(comp.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(n.length, 28);
  central.writeUInt32LE(0, 42);
  const cdOff = 30 + n.length + comp.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(46 + n.length, 12);
  eocd.writeUInt32LE(cdOff, 16);
  return new Uint8Array(Buffer.concat([local, n, comp, central, n, eocd]));
}

describe('browser history parser', () => {
  it('reads a Takeout Chrome BrowserHistory.json, counting visits and account pages per host', async () => {
    const r = await parseHistory(
      enc({
        'Browser History': [
          { url: 'https://www.shop.example/cart', title: 'Cart', time_usec: 1 },
          { url: 'https://www.shop.example/account/orders', title: 'Orders', time_usec: 2 },
          { url: 'https://accounts.mail.example/', title: 'x', time_usec: 3 },
          { url: 'chrome://settings', title: 'x' },
          { url: 'http://localhost:3000/login' },
          { url: 'not a url' },
          { title: 'no url' },
        ],
      }),
    );
    expect(r.format).toBe('takeout_chrome');
    expect(r.urls).toBe(3);
    expect(byHost(r)).toEqual({ 'www.shop.example': [2, 1], 'accounts.mail.example': [1, 1] });
  });

  it('reads Takeout My Activity, Safari History.json (visit counts) and a Safari zip', async () => {
    const act = await parseHistory(
      enc([
        { header: 'Chrome', title: 'Visited x', titleUrl: 'https://forum.example/signin?next=/' },
        { header: 'Chrome', title: 'Searched' },
      ]),
    );
    expect(act.format).toBe('takeout_activity');
    expect(byHost(act)).toEqual({ 'forum.example': [1, 1] });

    const safari = {
      metadata: { browser_name: 'Safari', data_type: 'history' },
      history: [
        { url: 'https://news.example/today', visit_count: 12 },
        { url: 'https://bank.example/log-in', visit_count: 0 },
      ],
    };
    const s = await parseHistory(enc(safari));
    expect(s.format).toBe('safari');
    expect(byHost(s)).toEqual({ 'news.example': [12, 0], 'bank.example': [1, 1] });

    const z = await parseHistory(zip('Safari Export/History.json', enc(safari)));
    expect(byHost(z)).toEqual(byHost(s));
    const t = await parseHistory(
      zip('Takeout/Chrome/BrowserHistory.json', enc({ 'Browser History': [{ url: 'https://a.example/' }] })),
    );
    expect(t.format).toBe('takeout_chrome');
  });

  it('pulls URLs out of any text or CSV, and lists of strings', async () => {
    const r = await parseHistory(
      enc('\uFEFFurl,title\n"https://a.example/settings",A\nhttps://b.example/x, B\nftp://c.example\n'),
    );
    expect(r.format).toBe('text');
    expect(byHost(r)).toEqual({ 'a.example': [1, 1], 'b.example': [1, 0] });
    expect(byHost(await parseHistory(enc(['https://c.example/'])))).toEqual({ 'c.example': [1, 0] });
  });

  it('refuses files without URLs, bad JSON, unknown JSON, zips without history and binary', async () => {
    expect(await code(parseHistory(enc('hello')))).toBe('unknown_format');
    expect(await code(parseHistory(enc('{"Browser History": [')))).toBe('invalid_file');
    expect(await code(parseHistory(enc({ items: [] })))).toBe('unknown_format');
    expect(await code(parseHistory(zip('other.json', enc('{}'))))).toBe('unknown_format');
    expect(await code(parseHistory(new Uint8Array([0xff, 0xfe, 0x00])))).toBe('invalid_file');
  });

  it('spots sign-in and account pages without matching ordinary words', () => {
    const yes = [
      'https://x.example/login',
      'https://x.example/en/sign-in/',
      'https://login.x.example/',
      'https://x.example/settings/security',
    ];
    const no = ['https://x.example/blog/logistics', 'https://x.example/accountability', 'https://x.example/'];
    for (const u of yes) expect(looksLikeAccount(new URL(u)), u).toBe(true);
    for (const u of no) expect(looksLikeAccount(new URL(u)), u).toBe(false);
  });
});
