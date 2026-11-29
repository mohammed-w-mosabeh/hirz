import { describe, expect, it } from 'vitest';
import type { Recovery, SiteSupport } from '@hirz/shared';
import { effectiveMethods, hardening, smsSpof, type AnalyzableAccount } from '../src/accounts/analyze.ts';
import { lookupSite, parsePasskeysV1, parseTwofaV4, safeHttpsUrl } from '../src/accounts/datasets.ts';
import { domainAndParents, loadTierTable, suggestTier } from '../src/accounts/tiers.ts';

/** Pure account-inventory logic (ADR 0013). */

const NO_REC: Recovery = {
  emailIdentityId: null,
  phoneIdentityId: null,
  codesStored: false,
  verified: false,
};
const NO_SITE: SiteSupport = { twofa: null, passkeys: null };
const acct = (over: Partial<AnalyzableAccount> = {}): AnalyzableAccount => ({
  id: 'a1',
  domain: 'example.com',
  label: 'example.com',
  tier: 'normal',
  status: 'active',
  methods: [],
  smsFallback: false,
  twofaPhoneId: null,
  recovery: NO_REC,
  ...over,
});

describe('tiers', () => {
  const table = loadTierTable();
  it('suggests from data/critical-domains.yml, matching parent domains', () => {
    expect(suggestTier(table, 'gmail.com')).toEqual({ tier: 'critical', category: 'email' });
    expect(suggestTier(table, 'vault.bitwarden.com')).toEqual({
      tier: 'critical',
      category: 'password_manager',
    });
    expect(suggestTier(table, 'linkedin.com').tier).toBe('high');
    expect(suggestTier(table, 'example.org')).toEqual({ tier: 'normal', category: null });
    // Not a parent-domain match: a lookalike suffix.
    expect(suggestTier(table, 'notgmail.com').tier).toBe('normal');
  });
  it('lists parents without the bare TLD', () => {
    expect(domainAndParents('a.b.example.com')).toEqual(['a.b.example.com', 'b.example.com', 'example.com']);
  });
});

describe('dataset parsers', () => {
  it('keeps only known methods and https links (2FA Directory v4)', () => {
    const m = parseTwofaV4({
      'example.com': {
        methods: ['sms', 'totp', 'u2f', 'bogus', 'totp'],
        documentation: 'https://example.com/2fa',
        recovery: 'javascript:alert(1)',
      },
      'nofa.com': {},
      'Bad Domain!': { methods: ['sms'] },
      'creds.com': { methods: ['totp'], documentation: 'https://user:pw@creds.com/' },
      'http.com': { methods: ['totp'], documentation: 'http://http.com/' },
      'arr.com': ['not', 'an', 'object'],
    });
    expect(m.get('example.com')).toEqual({
      methods: ['sms', 'totp', 'u2f'],
      documentation: 'https://example.com/2fa',
      recovery: null,
    });
    expect(m.get('nofa.com')).toEqual({ methods: [], documentation: null, recovery: null });
    expect(m.has('bad domain!')).toBe(false);
    expect(m.get('creds.com')!.documentation).toBeNull();
    expect(m.get('http.com')!.documentation).toBeNull();
    expect(m.has('arr.com')).toBe(false);
  });

  it('keeps sites with passkey support only (Passkeys Directory v1)', () => {
    const m = parsePasskeysV1({
      'a.com': { passwordless: 'allowed', documentation: 'https://a.com/pk' },
      'b.com': { mfa: 'allowed' },
      'c.com': { contact: { twitter: 'c' } },
    });
    expect(m.get('a.com')).toEqual({ passwordless: true, mfa: false, documentation: 'https://a.com/pk' });
    expect(m.get('b.com')).toEqual({ passwordless: false, mfa: true, documentation: null });
    expect(m.has('c.com')).toBe(false);
  });

  it('rejects non-objects and never throws on arbitrary JSON values inside', () => {
    expect(() => parseTwofaV4([])).toThrow();
    expect(() => parsePasskeysV1('x')).toThrow();
    // Seeded fuzz: odd values in every field never crash and never yield a non-https link.
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const odd = [null, 1, 'x', [], {}, ['sms', 2], 'data:text/html,x', 'https://ok.example/p', true];
    const pick = () => odd[Math.floor(rnd() * odd.length)];
    for (let i = 0; i < 300; i++) {
      const obj = {
        [`s${i}.example.com`]: {
          methods: pick(),
          documentation: pick(),
          recovery: pick(),
          passwordless: pick(),
        },
      };
      for (const site of parseTwofaV4(obj).values()) {
        for (const u of [site.documentation, site.recovery])
          if (u) expect(u.startsWith('https://')).toBe(true);
      }
      parsePasskeysV1(obj);
    }
  });

  it('safe URLs and parent-domain lookup', () => {
    expect(safeHttpsUrl('https://x.com/a')).toBe('https://x.com/a');
    expect(safeHttpsUrl(`https://x.com/${'a'.repeat(600)}`)).toBeNull();
    expect(safeHttpsUrl(42)).toBeNull();
    const map = new Map([['example.com', 1]]);
    expect(lookupSite(map, 'accounts.example.com')).toBe(1);
    expect(lookupSite(map, 'example.org')).toBeNull();
  });
});

describe('effective methods and checklist', () => {
  it('adds vault TOTP/passkey to declared methods', () => {
    expect(effectiveMethods(['sms'], { hasTotp: true, hasPasskey: false })).toEqual(['sms', 'totp']);
    expect(effectiveMethods(['passkey'], null)).toEqual(['passkey']);
  });

  it('marks each hardening item', () => {
    const base = hardening(acct(), NO_SITE);
    expect(Object.fromEntries(base.map((x) => [x.item, x.state]))).toEqual({
      phishing_resistant: 'todo',
      recovery_codes: 'todo',
      recovery_contact: 'todo',
      no_sms: 'done',
    });
    const good = hardening(
      acct({
        methods: ['passkey', 'totp'],
        recovery: { emailIdentityId: 'e', phoneIdentityId: null, codesStored: true, verified: true },
      }),
      NO_SITE,
    );
    expect(good.every((x) => x.state === 'done')).toBe(true);
    expect(
      hardening(acct({ methods: ['totp'], smsFallback: true }), NO_SITE).find((x) => x.item === 'no_sms')!
        .state,
    ).toBe('todo');
  });

  it('uses datasets for not-applicable items', () => {
    const smsOnly: SiteSupport = {
      twofa: { methods: ['sms'], documentation: null, recovery: null },
      passkeys: null,
    };
    const s = Object.fromEntries(
      hardening(acct({ methods: ['sms'] }), smsOnly).map((x) => [x.item, x.state]),
    );
    expect(s.phishing_resistant).toBe('na');
    expect(s.no_sms).toBe('na');
    const withU2f: SiteSupport = {
      twofa: { methods: ['sms', 'u2f'], documentation: null, recovery: null },
      passkeys: null,
    };
    const t = Object.fromEntries(
      hardening(acct({ methods: ['sms'] }), withU2f).map((x) => [x.item, x.state]),
    );
    expect(t.phishing_resistant).toBe('todo');
    expect(t.no_sms).toBe('todo');
  });
});

describe('SMS SPOF', () => {
  it('groups by phone, merges 2FA + recovery use and flags sole factors', () => {
    const groups = smsSpof(
      [
        acct({ id: 'bank', domain: 'bank.com', tier: 'critical', methods: ['sms'], twofaPhoneId: 'p1' }),
        acct({
          id: 'mail',
          domain: 'mail.com',
          tier: 'critical',
          methods: ['totp'],
          smsFallback: true,
          twofaPhoneId: 'p1',
          recovery: { ...NO_REC, phoneIdentityId: 'p1' },
        }),
        acct({ id: 'shop', domain: 'shop.com', methods: ['sms'] }),
        acct({ id: 'safe', domain: 'safe.com', methods: ['passkey'] }),
        acct({ id: 'gone', domain: 'gone.com', methods: ['sms'], twofaPhoneId: 'p1', status: 'deleted' }),
        acct({
          id: 'rec',
          domain: 'rec.com',
          recovery: { ...NO_REC, phoneIdentityId: 'p2', codesStored: true },
        }),
      ],
      new Set(['p2']),
    );
    expect(groups.map((g) => [g.phoneIdentityId, g.carrierLocked, g.accounts.map((a) => a.id)])).toEqual([
      ['p1', false, ['bank', 'mail']],
      ['p2', true, ['rec']],
      [null, false, ['shop']],
    ]);
    const p1 = groups[0]!.accounts;
    expect(p1[0]).toMatchObject({ id: 'bank', via: ['twofa'], soleFactor: true });
    // TOTP exists, but recovery relies only on the phone.
    expect(p1[1]).toMatchObject({ id: 'mail', via: ['recovery', 'twofa'], soleFactor: true });
    expect(groups[1]!.accounts[0]).toMatchObject({ soleFactor: false });
  });
});
