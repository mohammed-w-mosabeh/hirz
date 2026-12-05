import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  csvHeader,
  csvRecords,
  guessMapping,
  parseGenericCsv,
  parseMappingArg,
  validateMapping,
  ImportError,
  parseCsv,
  parseExport,
  parseXml,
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
    ['lastpass.csv', 'lastpass', 2],
    ['dashlane.csv', 'dashlane', 2],
    ['nordpass.csv', 'nordpass', 2],
    ['enpass.json', 'enpass', 2],
    ['keepass2.xml', 'keepass2', 2],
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

describe('XML parser', () => {
  it('keeps attribute names from the file off the prototype chain', () => {
    const doc = parseXml('<a __proto__="x" constructor="y" toString="z"/>');
    const attrs = doc.attrs;
    expect(Object.getPrototypeOf(attrs)).toBeNull();
    expect(attrs['__proto__']).toBe('x');
    expect(attrs['constructor']).toBe('y');
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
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

describe('more importers (ADR 0021)', () => {
  it('skip notes, cards, form fills, trash, recycle bin and KeePass history', async () => {
    expect((await parseExport(fixture('lastpass.csv'))).skipped).toBe(1);
    expect((await parseExport(fixture('nordpass.csv'))).skipped).toBe(1);
    const en = await parseExport(fixture('enpass.json'));
    expect(en.skipped).toBe(2);
    expect(en.items.map((i) => i.password)).toEqual([REUSED, 'En-Wiki-Pw-9']); // deleted field ignored
    expect(en.items[1]!.username).toBe('carol@example.test');
    const kp = await parseExport(fixture('keepass2.xml'));
    expect(kp.items.map((i) => i.password)).toEqual([REUSED, 'Kp2<Bank>&Pw']);
    expect(JSON.stringify(kp.items)).not.toContain('Kp2-Old-History-Pw');
    expect(JSON.stringify(kp.items)).not.toContain('Kp2-Deleted-Pw');
  });

  it('maps TOTP, names, extra URLs and dates', async () => {
    const lp = await parseExport(fixture('lastpass.csv'));
    expect(lp.items[0]).toMatchObject({ name: 'Example', hasTotp: true, username: 'alice@example.test' });
    const dl = await parseExport(fixture('dashlane.csv'));
    expect(dl.items.map((i) => [i.username, i.hasTotp])).toEqual([
      ['alice@example.test', true],
      ['bob-dash-alt', false],
    ]);
    const np = await parseExport(fixture('nordpass.csv'));
    expect(np.items[0]!.urls).toEqual(['https://login.example.com', 'https://www.example.com']);
    const en = await parseExport(fixture('enpass.json'));
    expect(en.items[0]).toMatchObject({ hasTotp: true, modifiedAt: 1717200000 * 1000 });
    const kp = await parseExport(fixture('keepass2.xml'));
    expect(kp.items[0]).toMatchObject({
      name: 'Example & Co',
      hasTotp: true,
      modifiedAt: Date.UTC(2024, 1, 3, 4, 5, 6),
    });
  });

  it('the XML reader refuses DOCTYPE/entities, mismatched tags and deep nesting', async () => {
    const bomb = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><KeePassFile>&a;</KeePassFile>';
    expect(await code(parseExport(new TextEncoder().encode(bomb)))).toBe('unknown_format');
    expect(() => parseXml('<!DOCTYPE x><KeePassFile/>')).toThrow(ImportError);
    expect(() => parseXml('<a><b></a></b>')).toThrow(ImportError);
    expect(() => parseXml(`${'<g>'.repeat(100)}${'</g>'.repeat(100)}`)).toThrow(ImportError);
    expect(parseXml('<a x="1 &lt; 2">t&#65;&#x42;<b/></a>')).toMatchObject({
      name: 'a',
      attrs: { x: '1 < 2' },
      text: 'tAB',
      children: [{ name: 'b' }],
    });
  });

  it('XML property: arbitrary input only ever fails with ImportError', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        try {
          parseXml(s);
        } catch (e) {
          expect(e).toBeInstanceOf(ImportError);
        }
      }),
    );
  });

  it('a Bitwarden export with custom fields is still Bitwarden, not Enpass', async () => {
    const d = {
      encrypted: false,
      folders: [],
      items: [
        {
          type: 1,
          name: 'x',
          fields: [{ name: 'a', value: 'b' }],
          login: { uris: [{ uri: 'https://x.example' }], password: 'Bw-Field-Pw-1' },
        },
      ],
    };
    expect((await parseExport(new TextEncoder().encode(JSON.stringify(d)))).source).toBe('bitwarden');
  });
});

describe('generic CSV mapping (ADR 0021)', () => {
  const text = new TextDecoder().decode(fixture('generic.csv'));
  const mapping = {
    url: 'Web Address',
    name: 'site name',
    username: 'login',
    password: 'secret',
    totp: 'one-time code',
    modified: 'changed on',
  };

  it('reads only column names and the row count', () => {
    const h = csvHeader(text);
    expect(h).toEqual({
      columns: ['site name', 'web address', 'login', 'secret', 'one-time code', 'changed on', 'notes'],
      rows: 3,
    });
    expect(JSON.stringify(h)).not.toContain(REUSED);
  });

  it('guesses common headers and leaves unknown ones unmapped', () => {
    expect(guessMapping(['url', 'username', 'password', 'title', 'totp'])).toEqual({
      url: 'url',
      username: 'username',
      password: 'password',
      name: 'title',
      totp: 'totp',
    });
    expect(guessMapping(csvHeader(text).columns)).toEqual({ username: 'login', password: 'secret' });
  });

  it('parses with a mapping through parseExport', async () => {
    const r = await parseExport(fixture('generic.csv'), 'generic', mapping);
    expect(r.source).toBe('generic');
    expect(r.items).toHaveLength(2);
    expect(r.skipped).toBe(1);
    expect(r.items[0]).toMatchObject({
      name: 'Example Shop',
      urls: ['https://shop.example.com'],
      username: 'alice@example.com',
      password: REUSED,
      hasTotp: false,
      modifiedAt: Date.parse('2025-04-01T10:00:00Z'),
    });
    expect(r.items[1]).toMatchObject({ urls: ['bank.example.org'], hasTotp: true, modifiedAt: null });
  });

  it('rejects missing, unknown, duplicate and non-string mappings', async () => {
    const bad: unknown[] = [
      undefined,
      null,
      [],
      { url: 'web address' },
      { password: 'secret' },
      { url: 'web address', password: 'nope' },
      { url: 'secret', password: 'secret' },
      { url: 'web address', password: 'secret', notes: 'notes' },
      { url: 'web address', password: 'secret', name: 5 },
    ];
    for (const m of bad)
      expect(await code(parseExport(fixture('generic.csv'), 'generic', m))).toBe('invalid_mapping');
    expect(() =>
      validateMapping(
        JSON.parse('{"url":"web address","password":"secret","__proto__":"login"}'),
        csvHeader(text).columns,
      ),
    ).toThrow(ImportError);
  });

  it('parses the CLI --map form', () => {
    expect(parseMappingArg('url=Web Address, password = Secret,username=Login')).toEqual({
      url: 'Web Address',
      password: 'Secret',
      username: 'Login',
    });
    for (const a of ['', 'url', '=x', 'url=a,url=b', '__proto__=a,__proto__=b'])
      expect(() => parseMappingArg(a)).toThrow(ImportError);
  });

  it('never throws anything but ImportError on random input', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), fc.dictionary(fc.string(), fc.string()), (s, m) => {
        try {
          parseGenericCsv(s, m);
          csvHeader(s);
        } catch (e) {
          if (!(e instanceof ImportError)) throw e;
        }
      }),
    );
  });
});
