import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseExport } from '@hirz/importers';
import { derivedEntrySchema, importCreateSchema } from '@hirz/shared';
import {
  analysisKeys,
  analyze,
  crackBucket,
  lengthBucket,
  parseRange,
  registrableDomain,
  sha1Hex,
  strength,
  usernameIndex,
} from './index.ts';

const fixture = (n: string) =>
  new Uint8Array(readFileSync(new URL(`../../importers/fixtures/${n}`, import.meta.url)));
const CS = new Uint8Array(32).fill(7);
const CS2 = new Uint8Array(32).fill(9);

/** Fake Pwned Passwords range endpoint: knows the reused fixture password (count 42) and pads. */
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex').toUpperCase();
function fakeRanges(known: Record<string, number>) {
  const sent: string[] = [];
  const fetchRange = async (prefix: string) => {
    sent.push(prefix);
    const lines = Object.entries(known)
      .map(([pw, n]) => [sha1(pw), n] as const)
      .filter(([h]) => h.startsWith(prefix))
      .map(([h, n]) => `${h.slice(5)}:${n}`);
    lines.push(`${'0'.repeat(35)}:0`); // padding
    return lines.join('\r\n');
  };
  return { fetchRange, sent };
}

describe('analysis primitives', () => {
  it('registrable domain via the PSL', () => {
    expect(registrableDomain('https://login.example.com/signin')).toBe('example.com');
    expect(registrableDomain('https://www.bank.example.co.uk/')).toBe('example.co.uk');
    expect(registrableDomain('forum.example.org')).toBe('example.org');
    expect(registrableDomain('https://192.168.1.1/')).toBeNull();
    expect(registrableDomain('http://localhost:8080')).toBeNull();
    expect(registrableDomain('not a url')).toBeNull();
  });

  it('buckets', () => {
    expect(lengthBucket('short')).toBe('lt8');
    expect(lengthBucket('😀'.repeat(8))).toBe('8to11'); // code points
    expect(lengthBucket('x'.repeat(25))).toBe('20plus');
    expect(crackBucket(1)).toBe('instant');
    expect(crackBucket(NaN)).toBe('instant');
    expect(crackBucket(1e12)).toBe('centuries');
  });

  it('strength recognises Arabic transliterations', () => {
    expect(strength('password123').score).toBeLessThanOrEqual(1);
    expect(strength('7abibi2024').score).toBeLessThanOrEqual(2);
    expect(strength('correct-Horse-battery-staple-91!').score).toBe(4);
  });

  it('username index is normalised, keyed and 96-bit', async () => {
    const k = await analysisKeys(CS);
    const a = await usernameIndex(k, ' Alice@Example.TEST ');
    expect(a).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(await usernameIndex(k, 'alice@example.test')).toBe(a);
    expect(await usernameIndex(await analysisKeys(CS2), 'alice@example.test')).not.toBe(a);
  });

  it('range parsing and SHA-1', async () => {
    expect(await sha1Hex('password')).toBe('5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8');
    const m = parseRange('1E4C9B93F3F0682250B6CF8331B7EE68FD8:9545824\r\nGARBAGE\n' + '0'.repeat(35) + ':0');
    expect(m.get('1E4C9B93F3F0682250B6CF8331B7EE68FD8')).toBe(9545824);
    expect(m.size).toBe(2);
  });
});

describe('analyze (zero-knowledge boundary)', () => {
  const PASSWORDS = ['Fixture-Reused-Pw1!', 'Fx,with"quote', 'password123'];

  it('derives facts from a Chrome export, detects reuse across managers, and validates', async () => {
    const keys = await analysisKeys(CS);
    const ranges = fakeRanges({ password123: 123456, 'Fixture-Reused-Pw1!': 42 });
    const chrome = await parseExport(fixture('chromium.csv'));
    const bw = await parseExport(fixture('bitwarden.json'));
    const a = await analyze(chrome.items, { keys, fetchRange: ranges.fetchRange });
    const b = await analyze(bw.items, { keys, fetchRange: ranges.fetchRange });

    expect(a.entries.map((e) => e.domain)).toEqual(['example.com', 'example.co.uk', 'example.org']);
    expect(a.entries[0]).toMatchObject({ pwnedCount: 42, urlInsecure: false, lengthBucket: '16to19' });
    expect(a.entries[2]).toMatchObject({ pwnedCount: 123456, urlInsecure: true, strength: 0 });
    expect(a.entries[1]!.pwnedCount).toBe(0);
    expect(a.pwnedChecked).toBe(true);
    // Same password + username in two managers → same tags (cross-import dedupe & reuse).
    expect(b.entries[0]!.reuseGroup).toBe(a.entries[0]!.reuseGroup);
    expect(b.entries[0]!.usernameBidx).toBe(a.entries[0]!.usernameBidx);
    expect(b.entries[0]).toMatchObject({ hasTotp: true, hasPasskey: true });
    // Only 5-char prefixes left the "client".
    expect(ranges.sent.every((p) => /^[0-9A-F]{5}$/.test(p))).toBe(true);
    expect(a.prefixesSent.length).toBeGreaterThan(0);

    for (const e of [...a.entries, ...b.entries]) expect(derivedEntrySchema.parse(e)).toEqual(e);
  });

  it('household tags match across members holding the same HRK (ADR 0019)', async () => {
    const hrk = new Uint8Array(32).fill(7);
    const chrome = await parseExport(fixture('chromium.csv'));
    const chrome2 = await parseExport(fixture('chromium.csv'));
    const a = await analyze(chrome.items, { keys: await analysisKeys(CS, hrk) });
    const b = await analyze(chrome2.items, { keys: await analysisKeys(CS2, hrk) });
    expect(a.entries[0]!.householdReuseTag).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(b.entries[0]!.householdReuseTag).toBe(a.entries[0]!.householdReuseTag);
    expect(b.entries[0]!.reuseGroup).not.toBe(a.entries[0]!.reuseGroup); // personal tags stay personal
    const none = await analyze((await parseExport(fixture('chromium.csv'))).items, {
      keys: await analysisKeys(CS),
    });
    expect(none.entries.every((e) => e.householdReuseTag === null)).toBe(true);
  });

  it('the payload never contains plaintext passwords, usernames or their unsalted hashes', async () => {
    const keys = await analysisKeys(CS);
    const all = [];
    for (const f of [
      'chromium.csv',
      'firefox.csv',
      'bitwarden.csv',
      'bitwarden.json',
      'keepassxc.csv',
      '1password.csv',
      'apple.csv',
      'protonpass.csv',
      'protonpass.json',
      'export.1pux',
    ]) {
      const r = await parseExport(fixture(f));
      // Names are checked too, except ones that are just a hostname (the registrable domain is sent by design).
      const plain = r.items
        .flatMap((i) => [i.password, i.username, i.name && /^[a-z0-9.-]+$/i.test(i.name) ? null : i.name])
        .filter((x): x is string => !!x);
      const { entries } = await analyze(r.items, { keys, fetchRange: fakeRanges({}).fetchRange });
      const payload = JSON.stringify(
        importCreateSchema.parse({ sourceType: r.source, via: 'web', entries, skipped: r.skipped }),
      );
      for (const p of [...plain, ...PASSWORDS]) {
        expect(payload).not.toContain(p);
        expect(payload).not.toContain(sha1(p));
        expect(payload).not.toContain(sha1(p).slice(0, 10));
        expect(payload).not.toContain(createHash('sha256').update(p).digest('hex'));
        expect(payload.toLowerCase()).not.toContain(sha1(p).toLowerCase());
      }
      // Items are scrubbed after analysis.
      expect(r.items.every((i) => i.password === null && i.username === null)).toBe(true);
      all.push(...entries);
    }
    expect(all.length).toBeGreaterThan(10);
  });

  it('reports "not checked" for the whole import when the range lookup fails', async () => {
    const keys = await analysisKeys(CS);
    const r = await parseExport(fixture('chromium.csv'));
    let n = 0;
    const res = await analyze(r.items, {
      keys,
      fetchRange: async () => {
        if (n++ > 0) throw new Error('provider off');
        return '';
      },
    });
    expect(res.pwnedChecked).toBe(false);
    expect(res.entries.every((e) => e.pwnedCount === null)).toBe(true);
    const off = await analyze((await parseExport(fixture('chromium.csv'))).items, { keys });
    expect(off.pwnedChecked).toBe(false);
  });

  it('property: any items produce schema-valid entries free of the password', async () => {
    const keys = await analysisKeys(CS);
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            password: fc.option(fc.string({ minLength: 6, maxLength: 40 }), { nil: null }),
            username: fc.option(fc.string({ minLength: 3, maxLength: 30 }), { nil: null }),
            url: fc.constantFrom('https://a.example.com/x', 'http://b.example.org', 'garbage', ''),
            hasTotp: fc.boolean(),
          }),
          { maxLength: 8 },
        ),
        async (rows) => {
          const items = rows.map((r) => ({
            name: null,
            urls: r.url ? [r.url] : [],
            username: r.username,
            password: r.password,
            hasTotp: r.hasTotp,
            hasPasskey: false,
            modifiedAt: null,
          }));
          const { entries } = await analyze(items, { keys });
          const json = JSON.stringify(entries);
          for (const [i, e] of entries.entries()) {
            derivedEntrySchema.parse(e);
            const p = rows[i]!.password;
            if (p && p.length >= 6 && !/^[A-Za-z0-9_-]+$/.test(p)) expect(json).not.toContain(p);
          }
        },
      ),
      { numRuns: 40 },
    );
  }, 60_000);
});

describe('client secret wrapping (ADR 0012)', () => {
  it('round-trips under a PRF-derived key and binds user + kind', async () => {
    const { newClientSecret, prfWrappingKey, unwrapClientSecret, wrapClientSecret, prfSalt } =
      await import('./cswrap.ts');
    expect((await prfSalt()).length).toBe(32);
    const cs = newClientSecret();
    const key = await prfWrappingKey(new Uint8Array(32).fill(1));
    const w = await wrapClientSecret(key, cs, 'usr_1', 'prf');
    expect(w).toMatch(/^[A-Za-z0-9_-]{80}$/);
    expect(await unwrapClientSecret(key, w, 'usr_1', 'prf')).toEqual(cs);
    const other = await prfWrappingKey(new Uint8Array(32).fill(2));
    await expect(unwrapClientSecret(other, w, 'usr_1', 'prf')).rejects.toThrow('wrong_secret');
    await expect(unwrapClientSecret(key, w, 'usr_2', 'prf')).rejects.toThrow('wrong_secret');
    await expect(unwrapClientSecret(key, w, 'usr_1', 'passphrase')).rejects.toThrow('wrong_secret');
    // Same CS wrapped twice → different blobs (random IV), same analysis keys downstream.
    expect(await wrapClientSecret(key, cs, 'usr_1', 'prf')).not.toBe(w);
  });

  it('passphrase wrapping uses Argon2id and rejects a wrong passphrase', async () => {
    const { newClientSecret, newSalt, passphraseWrappingKey, unwrapClientSecret, wrapClientSecret } =
      await import('./cswrap.ts');
    const cs = newClientSecret();
    const salt = newSalt();
    const w = await wrapClientSecret(
      await passphraseWrappingKey('correct horse', salt),
      cs,
      'u',
      'passphrase',
    );
    expect(
      await unwrapClientSecret(await passphraseWrappingKey('correct horse', salt), w, 'u', 'passphrase'),
    ).toEqual(cs);
    await expect(
      unwrapClientSecret(await passphraseWrappingKey('wrong horse', salt), w, 'u', 'passphrase'),
    ).rejects.toThrow('wrong_secret');
  }, 30_000);
});
