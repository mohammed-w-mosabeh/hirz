import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { diffLines } from '../src/commands.ts';
import { checkServerUrl, devicePath, loadDevice, saveDevice } from '../src/config.ts';
import { firstLine, redact } from '../src/errors.ts';
import { mapOpItems, parseJsonStream } from '../src/onepassword.ts';

const item = (over: object = {}) => ({
  id: 'abc',
  title: 'Example',
  category: 'LOGIN',
  fields: [
    { id: 'username', type: 'STRING', purpose: 'USERNAME', label: 'username', value: 'alice@example.test' },
    { id: 'password', type: 'CONCEALED', purpose: 'PASSWORD', label: 'password', value: 'Op-Fixture-Pw-1' },
    { id: 'otp', type: 'OTP', label: 'one-time password', value: 'otpauth://totp/x?secret=ABC' },
  ],
  urls: [{ label: 'website', primary: true, href: 'https://login.example.com' }],
  updated_at: '2024-02-03T04:05:06Z',
  ...over,
});

describe('1Password CLI mapping (ADR 0020)', () => {
  it('maps login items by field purpose/type and skips the rest', () => {
    const r = mapOpItems([
      item(),
      item({ category: 'SECURE_NOTE' }),
      item({ fields: [], urls: [] }),
      item({ urls: undefined, fields: [{ purpose: 'PASSWORD', value: 'x-only-password' }] }),
    ]);
    expect(r.skipped).toBe(2);
    expect(r.items[0]).toEqual({
      name: 'Example',
      urls: ['https://login.example.com'],
      username: 'alice@example.test',
      password: 'Op-Fixture-Pw-1',
      hasTotp: true,
      hasPasskey: false,
      modifiedAt: Date.UTC(2024, 1, 3, 4, 5, 6),
    });
    expect(r.items[1]).toMatchObject({
      urls: [],
      password: 'x-only-password',
      hasTotp: false,
      username: null,
    });
  });

  it('reads an array, one object, or objects back to back', () => {
    const a = item();
    const b = item({ id: 'def', title: 'B {tricky} "quote"' });
    expect(parseJsonStream(JSON.stringify([a, b]))).toEqual([a, b]);
    expect(parseJsonStream(JSON.stringify(a))).toEqual([a]);
    expect(parseJsonStream(`${JSON.stringify(a, null, 2)}\n${JSON.stringify(b, null, 2)}\n`)).toEqual([a, b]);
    expect(parseJsonStream('  ')).toEqual([]);
    expect(() => parseJsonStream('{"a": {')).toThrow();
  });

  it('property: any concatenation of JSON objects round-trips', () => {
    fc.assert(
      fc.property(fc.array(fc.dictionary(fc.string(), fc.jsonValue()), { maxLength: 5 }), (objs) => {
        const text = objs.map((o) => JSON.stringify(o)).join('\n');
        expect(parseJsonStream(text)).toEqual(objs.map((o) => JSON.parse(JSON.stringify(o))));
      }),
    );
  });
});

describe('device file and server URL', () => {
  it('saves the device file with mode 0600 and loads it back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hirz-cli-'));
    const path = devicePath({ XDG_CONFIG_HOME: dir });
    expect(path).toBe(join(dir, 'hirz', 'device.json'));
    const d = { server: 'https://h.example', deviceId: 'cli_1', userId: 'usr_1', token: 't', deviceKey: 'k' };
    await saveDevice(path, d);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(await loadDevice(path)).toEqual(d);
    await expect(loadDevice(join(dir, 'missing.json'))).rejects.toMatchObject({
      code: 'not_enrolled',
      exit: 2,
    });
  });

  it('wants https except on loopback or with --allow-http', () => {
    expect(checkServerUrl('https://hirz.example.com/path', false)).toBe('https://hirz.example.com');
    expect(checkServerUrl('http://localhost:8080', false)).toBe('http://localhost:8080');
    expect(() => checkServerUrl('http://192.168.1.5:8080', false)).toThrow(/https/);
    expect(checkServerUrl('http://192.168.1.5:8080', true)).toBe('http://192.168.1.5:8080');
    expect(() => checkServerUrl('ftp://x', true)).toThrow();
    expect(() => checkServerUrl('nope', false)).toThrow(/Not a URL/);
  });

  it('redacts token-like strings from vendor errors', () => {
    expect(redact('session abcdefghijklmnopqrstuvwxyz0123 expired')).toBe('session [redacted] expired');
    expect(firstLine('\n  \nError: vault locked\nmore')).toBe('Error: vault locked');
  });
});

describe('re-import diff output', () => {
  it('prints counts only', () => {
    const z = { breached: 0, weak: 0, reused: 0, insecure: 0 };
    expect(
      diffLines({
        previous: 'imp_x',
        added: 2,
        removed: 1,
        changed: 3,
        fixed: { ...z, weak: 1, insecure: 2 },
        regressed: z,
      }),
    ).toEqual([
      'Since the last import: 2 new, 1 gone, 3 passwords changed.',
      '  Fixed: weak 1, not HTTPS 2.',
      '  New problems: none.',
    ]);
  });
});
