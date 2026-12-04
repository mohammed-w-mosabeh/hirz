import { describe, expect, it } from 'vitest';
import type { ExtensionDigest } from '@hirz/shared';
import { badgeFor, domainAndParents, judge, pageHost } from '../src/match.ts';

const digest: ExtensionDigest = {
  generatedAt: 1,
  twofa: { 'example.com': ['totp', 'u2f'], 'nopasskey.test': ['sms'] },
  passkeys: { 'example.com': 'passwordless', 'pk.test': 'mfa' },
  accounts: [
    { domain: 'example.com', tier: 'critical', methods: [] },
    { domain: 'mail.example.com', tier: 'high', methods: ['totp'] },
    { domain: 'nopasskey.test', tier: 'normal', methods: ['sms'] },
    { domain: 'old-forum.test', tier: 'normal', methods: [] },
    { domain: 'pk.test', tier: 'high', methods: ['passkey'] },
  ],
};

describe('page hosts', () => {
  it('accepts web pages only', () => {
    expect(pageHost('https://www.Example.com/login?x=1')).toBe('www.example.com');
    expect(pageHost('http://example.com')).toBe('example.com');
    for (const u of [
      'chrome://settings',
      'file:///etc/hosts',
      'https://10.0.0.1/',
      'http://[::1]/',
      'http://router/',
      'about:blank',
      undefined,
      'nonsense',
    ])
      expect(pageHost(u), String(u)).toBeNull();
  });
  it('walks parents but never the bare TLD', () => {
    expect(domainAndParents('a.b.example.co.uk')).toEqual([
      'a.b.example.co.uk',
      'b.example.co.uk',
      'example.co.uk',
      'co.uk',
    ]);
  });
});

describe('verdicts', () => {
  it('flags a tracked account without 2FA on a site that offers it', () => {
    const v = judge(digest, 'login.example.com');
    expect(v).toMatchObject({ advice: 'add_2fa', siteMethods: ['totp', 'u2f'], passkeys: 'passwordless' });
    expect(badgeFor(v)).toEqual({ text: '2FA', color: '#b91c1c' });
  });
  it('uses the most specific account and suggests passkeys where available', () => {
    const v = judge(digest, 'mail.example.com');
    expect(v.account?.domain).toBe('mail.example.com');
    expect(v.advice).toBe('add_passkey');
    expect(badgeFor(v)?.text).toBe('PK');
  });
  it('is quiet when the account is fine or not tracked', () => {
    expect(judge(digest, 'nopasskey.test').advice).toBe('ok');
    expect(judge(digest, 'pk.test').advice).toBe('ok');
    const untracked = judge(digest, 'www.unrelated.test');
    expect(untracked).toMatchObject({ advice: 'not_tracked', account: null, siteMethods: null });
    expect(badgeFor(untracked)).toBeNull();
    expect(badgeFor(judge(digest, 'nopasskey.test'))).toBeNull();
  });
  it('warns softly where no 2FA is known', () => {
    const v = judge(digest, 'old-forum.test');
    expect(v.advice).toBe('no_2fa_known');
    expect(badgeFor(v)?.text).toBe('!');
  });
  it('ignores inherited properties in the maps', () => {
    expect(judge(digest, 'constructor.test').siteMethods).toBeNull();
    expect(
      judge({ ...digest, twofa: JSON.parse('{"__proto__":{"x":1}}') }, 'proto.test').siteMethods,
    ).toBeNull();
  });
});
