import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { domainMatches, matchServiceBreaches } from '../src/breaches/match.ts';
import {
  htmlToText,
  normalizeDomain,
  parseHibpAccount,
  parseHibpCatalog,
  parseXposedOrNot,
  ParseError,
} from '../src/breaches/parse.ts';
import { loadPlaybooks, planFor } from '../src/breaches/playbooks.ts';
import { RateGate } from '../src/breaches/providers.ts';
import { dayOffset } from '../src/breaches/service.ts';

const catalogFixture = JSON.parse(
  readFileSync(new URL('./fixtures/hibp-breaches.json', import.meta.url), 'utf8'),
);

describe('breach parsers (synthetic fixtures)', () => {
  it('parses the HIBP catalog, skipping invalid entries and stripping HTML', () => {
    const { breaches, skipped } = parseHibpCatalog(catalogFixture);
    expect(skipped).toBe(1);
    expect(breaches.map((b) => b.name)).toEqual(['ExampleShop', 'SyntheticForum', 'FakeList']);
    const shop = breaches[0]!;
    expect(shop).toMatchObject({
      provider: 'hibp',
      providerKey: 'ExampleShop',
      domain: 'exampleshop.test',
      breachDate: '2024-03-01',
      addedDate: Date.parse('2024-04-02T10:00:00Z'),
      pwnCount: 120000,
      dataClasses: ['Email addresses', 'Passwords', 'Phone numbers'],
      flags: { verified: true, fabricated: false, spamList: false, stealerLog: false },
    });
    expect(shop.description).toBe('In March 2024, Example Shop suffered a breach & leaked passwords .');
    expect(shop.description).not.toMatch(/[<>]|alert/);
    expect(breaches[2]!.flags.fabricated).toBe(true);
    expect(() => parseHibpCatalog({ not: 'an array' })).toThrow(ParseError);
  });

  it('parses HIBP truncated account responses', () => {
    expect(parseHibpAccount([{ Name: 'ExampleShop' }, { Name: 'ExampleShop' }, { Name: 'Other' }])).toEqual([
      'ExampleShop',
      'Other',
    ]);
    expect(() => parseHibpAccount([{ Title: 'x' }])).toThrow(ParseError);
    expect(() => parseHibpAccount('nope')).toThrow(ParseError);
  });

  it('parses XposedOrNot found / not-found shapes', () => {
    expect(parseXposedOrNot({ breaches: [['ExampleShop', 'Other']] })).toEqual(['ExampleShop', 'Other']);
    expect(parseXposedOrNot({ breaches: ['ExampleShop'] })).toEqual(['ExampleShop']);
    expect(parseXposedOrNot({ Error: 'Not found' })).toEqual([]);
    expect(() => parseXposedOrNot({ Error: 'Something else' })).toThrow(ParseError);
    expect(() => parseXposedOrNot({ breaches: [[1, 2]] })).toThrow(ParseError);
    expect(() => parseXposedOrNot(null)).toThrow(ParseError);
  });

  it('decodes entities safely', () => {
    expect(htmlToText('a &lt;b&gt; &#39;c&#39; &#x263A; &bogus; &#0;')).toBe("a <b> 'c' ☺ &bogus;");
    expect(htmlToText('<style>x{}</style>ok')).toBe('ok');
  });

  it('normalises domains', () => {
    expect(normalizeDomain('WWW.Example.COM.')).toBe('example.com');
    expect(normalizeDomain('https://login.example.co.uk/path')).toBe('login.example.co.uk');
    for (const bad of ['', null, 'localhost', '1.2.3.4', 'a..b', 'exa mple.com', '-x.com']) {
      expect(normalizeDomain(bad), String(bad)).toBeNull();
    }
  });
});

describe('service-breached matching', () => {
  const b = (id: string, domain: string | null, flags = {}) => ({ id, name: id, domain, flags });
  it('matches exact domains and subdomains, not lookalikes', () => {
    expect(domainMatches('example.com', 'example.com')).toBe(true);
    expect(domainMatches('example.com', 'mail.example.com')).toBe(true);
    expect(domainMatches('example.com', 'www.example.com')).toBe(true);
    expect(domainMatches('example.com', 'notexample.com')).toBe(false);
    expect(domainMatches('mail.example.com', 'example.com')).toBe(false);
    expect(domainMatches('example.com', 'example.com.evil.test')).toBe(false);
  });

  it('ignores fabricated, spam-list and domainless breaches; dedups', () => {
    const accounts = [
      { userId: 'u1', accountId: 'a1', domain: 'shop.example.com' },
      { userId: 'u2', accountId: 'a2', domain: 'example.com' },
      { userId: 'u1', accountId: 'a3', domain: 'other.test' },
    ];
    const matches = matchServiceBreaches(
      [
        b('hibp:Ex', 'example.com'),
        b('hibp:Ex', 'example.com'),
        b('hibp:Fake', 'other.test', { fabricated: true }),
        b('hibp:Spam', 'other.test', { spamList: true }),
        b('hibp:NoDomain', null),
      ],
      accounts,
    );
    expect(matches).toEqual([
      { userId: 'u1', accountId: 'a1', breachId: 'hibp:Ex' },
      { userId: 'u2', accountId: 'a2', breachId: 'hibp:Ex' },
    ]);
  });
});

describe('playbooks', () => {
  const pbs = loadPlaybooks();
  it('loads the bundled YAML, sorted by priority', () => {
    expect(pbs.length).toBeGreaterThanOrEqual(8);
    expect(pbs.map((p) => p.priority)).toEqual([...pbs.map((p) => p.priority)].sort((a, b) => b - a));
  });

  it('builds a plan from data classes and flags, generic last', () => {
    const plan = planFor(pbs, { dataClasses: ['email addresses', 'PASSWORDS', 'Phone numbers'], flags: {} });
    expect(plan.map((p) => p.key)).toEqual(['password', 'phone', 'general']);
    expect(planFor(pbs, { dataClasses: [], flags: { stealerLog: true } }).map((p) => p.key)).toEqual([
      'stealer_log',
      'general',
    ]);
    expect(planFor(pbs, { dataClasses: [], flags: {} }).map((p) => p.key)).toEqual(['general']);
  });

  it('every playbook title and step has en + ar text (PLAN §18.7)', () => {
    for (const lang of ['en', 'ar']) {
      const cat = JSON.parse(
        readFileSync(new URL(`../../../packages/i18n/src/locales/${lang}.json`, import.meta.url), 'utf8'),
      ) as { playbooks: Record<string, { title: string; steps: Record<string, string> }> };
      for (const p of pbs) {
        expect(cat.playbooks[p.key]?.title, `${lang} ${p.key}.title`).toBeTruthy();
        for (const step of p.steps)
          expect(cat.playbooks[p.key]?.steps[step], `${lang} ${p.key}.${step}`).toBeTruthy();
      }
    }
  });

  it('rejects invalid playbook files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hirz-pb-'));
    writeFileSync(join(dir, 'x.yaml'), 'key: Bad Key\npriority: 1\neffortMinutes: 1\nsteps: [a1]\n');
    expect(() => loadPlaybooks(dir)).toThrow(/invalid playbook x.yaml/);
    writeFileSync(join(dir, 'x.yaml'), 'key: ok\npriority: 1\neffortMinutes: 1\nsteps: [a1]\nextra: 1\n');
    expect(() => loadPlaybooks(dir)).toThrow(/invalid playbook/);
  });
});

describe('scheduling helpers', () => {
  it('spreads identities across the day deterministically', () => {
    const a = dayOffset('idn_a');
    expect(dayOffset('idn_a')).toBe(a);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(86_400_000);
    expect(new Set(['a', 'b', 'c', 'd', 'e'].map(dayOffset)).size).toBe(5);
  });

  it('rate gate spaces calls', async () => {
    const waits: number[] = [];
    const gate = new RateGate(1000, async (ms) => void waits.push(ms));
    await gate.wait();
    await gate.wait();
    await gate.wait();
    expect(waits).toHaveLength(2);
    expect(waits[0]).toBeGreaterThan(900);
    expect(waits[1]).toBeGreaterThan(1900);
  });
});
