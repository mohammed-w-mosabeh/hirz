import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  csvRecords,
  ImportError,
  parseCsv,
  parseExport,
  readZipEntry,
  toMs,
  type SourceType,
} from './index.ts';

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
const REUSED = 'Fixture-Reused-Pw1!';
const code = async (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof ImportError ? e.code : String(e)),
  );

describe('format detection and parsing (synthetic fixtures)', () => {
  const cases: [string, SourceType, number][] = [
    ['chromium.csv', 'chromium', 3],
    ['firefox.csv', 'firefox', 2],
    ['bitwarden.csv', 'bitwarden', 2],
    ['bitwarden.json', 'bitwarden', 2],
    ['keepassxc.csv', 'keepassxc', 2],
    ['1password.csv', '1password', 2],
    ['apple.csv', 'apple', 2],
    ['protonpass.csv', 'protonpass', 1],
    ['protonpass.json', 'protonpass', 1],
    ['export.1pux', '1password', 1],
  ];
  it.each(cases)('%s → %s with %i logins', async (file, source, count) => {
    const r = await parseExport(fixture(file));
    expect(r.source).toBe(source);
    expect(r.items).toHaveLength(count);
    const ex = r.items.find((i) => i.password === REUSED)!;
    expect(ex, 'shared test entry').toBeDefined();
    expect(ex.urls.some((u) => u.includes('login.example.com'))).toBe(true);
    expect(ex.username).toBe('alice@example.test');
  });

  it('keeps passwords byte-exact and handles quoted commas/quotes/newlines', async () => {
    const r = await parseExport(fixture('chromium.csv'));
    expect(r.items[1]!.password).toBe('Fx,with"quote');
    expect(r.items[2]!.urls).toEqual(['http://old.example.org/login']);
  });

  it('extracts TOTP, passkeys, dates and multiple URLs', async () => {
    const bw = await parseExport(fixture('bitwarden.json'));
    expect(bw.items[0]).toMatchObject({
      hasTotp: true,
      hasPasskey: true,
      urls: ['https://login.example.com'], // android app URI dropped
      modifiedAt: Date.parse('2023-01-02T00:00:00.000Z'),
    });
    expect(bw.skipped).toBe(1);
    const bwc = await parseExport(fixture('bitwarden.csv'));
    expect(bwc.items[1]!.urls).toEqual(['https://a.example.com', 'https://b.example.com']);
    expect(bwc.skipped).toBe(1);
    const ff = await parseExport(fixture('firefox.csv'));
    expect(ff.items[1]!.modifiedAt).toBe(1650000000000);
    const kp = await parseExport(fixture('keepassxc.csv'));
    expect(kp.items[0]).toMatchObject({ hasTotp: true, modifiedAt: Date.parse('2024-02-03T04:05:06Z') });
    const pux = await parseExport(fixture('export.1pux'));
    expect(pux.items[0]).toMatchObject({ hasTotp: true, modifiedAt: 1700000000000 });
    expect(pux.items[0]!.urls).toEqual(['https://login.example.com', 'https://alt.example.com']);
    expect(pux.skipped).toBe(2);
    const pp = await parseExport(fixture('protonpass.json'));
    expect(pp.items[0]).toMatchObject({ hasPasskey: true, modifiedAt: 1710000000000 });
    const ap = await parseExport(fixture('apple.csv'));
    expect(ap.items[1]!.hasTotp).toBe(true);
  });

  it('refuses encrypted, unknown and malformed exports', async () => {
    expect(await code(parseExport(fixture('bitwarden-encrypted.json')))).toBe('encrypted_export');
    expect(await code(parseExport(new TextEncoder().encode('a,b,c\n1,2,3\n')))).toBe('unknown_format');
    expect(await code(parseExport(new TextEncoder().encode('{"hello": 1}')))).toBe('unknown_format');
    expect(await code(parseExport(new TextEncoder().encode('{"items": [')))).toBe('invalid_file');
    expect(await code(parseExport(new Uint8Array([0xff, 0xfe, 0x00, 0x41])))).toBe('invalid_file');
    expect(
      await code(parseExport(new TextEncoder().encode('name,url,username,password\n"unterminated'))),
    ).toBe('invalid_file');
    const zip = fixture('export.1pux');
    expect(await code(parseExport(zip.subarray(0, zip.length - 30)))).toBe('invalid_file');
    expect(await code(readZipEntry(zip, 'missing'))).toBe('unknown_format');
    expect(await code(readZipEntry(zip, 'export.data', 10))).toBe('too_large');
  });

  it('honours an explicit source for ambiguous CSV headers', async () => {
    const text = 'Title,URL,Username,Password,Notes,OTPAuth\nx,https://x.example.com,u,p,,\n';
    expect((await parseExport(new TextEncoder().encode(text))).source).toBe('apple');
    expect(await code(parseExport(new TextEncoder().encode(text), 'firefox'))).toBe('unknown_format');
  });
});

describe('CSV parser properties', () => {
  // Any table of strings, serialised per RFC 4180, parses back to itself.
  const cell = fc.string({ unit: fc.constantFrom('a', 'Z', '1', ' ', ',', '"', '\n', '\r', 'ع', 'é', ';') });
  const table = fc
    .integer({ min: 1, max: 5 })
    .chain((w) => fc.array(fc.array(cell, { minLength: w, maxLength: w }), { minLength: 1, maxLength: 8 }));
  const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

  it('round-trips quoted serialisation', () => {
    fc.assert(
      fc.property(table, fc.constantFrom('\n', '\r\n'), (rows, eol) => {
        const text = rows.map((r) => r.map(quote).join(',')).join(eol) + eol;
        // A row of one empty cell is a blank line by design.
        const expected = rows.filter((r) => !(r.length === 1 && r[0] === ''));
        expect(parseCsv(text)).toEqual(expected);
      }),
      { numRuns: 300 },
    );
  });

  it('never throws anything but ImportError on arbitrary input', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (s) => {
        try {
          csvRecords(s);
        } catch (e) {
          expect(e).toBeInstanceOf(ImportError);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('parseExport rejects arbitrary bytes only with ImportError', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 300 }), async (b) => {
        try {
          await parseExport(b);
        } catch (e) {
          expect(e).toBeInstanceOf(ImportError);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe('date parsing', () => {
  it('accepts ms, seconds and ISO; rejects nonsense', () => {
    expect(toMs(1700000000)).toBe(1700000000000);
    expect(toMs('1700000000000')).toBe(1700000000000);
    expect(toMs('2024-01-01T00:00:00Z')).toBe(Date.parse('2024-01-01T00:00:00Z'));
    for (const v of [0, -1, 'x', '', null, 1e20, '1900-01-01']) expect(toMs(v), String(v)).toBeNull();
  });
});
