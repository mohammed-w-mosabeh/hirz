import { domainToASCII } from 'node:url';
import { parse as parseDomain } from 'tldts';

/**
 * dnstwist-style permutations of a registrable domain (PLAN §2.7, ADR 0025 amendment 2.7c). Pure.
 * Techniques: omission, repetition, transposition, replacement (keyboard), insertion, hyphenation,
 * bitsquatting, homoglyph (ASCII and IDN, emitted as punycode), addition, dictionary, TLD swap.
 */

export type Technique =
  | 'omission'
  | 'repetition'
  | 'transposition'
  | 'replacement'
  | 'insertion'
  | 'hyphenation'
  | 'bitsquatting'
  | 'homoglyph'
  | 'idn'
  | 'addition'
  | 'dictionary'
  | 'tld';

export interface Candidate {
  name: string;
  technique: Technique;
}

export const MAX_CANDIDATES = 400;

const KEYBOARD: Record<string, string> = {
  q: '12wa',
  w: '23qase',
  e: '34wsdr',
  r: '45edft',
  t: '56rfgy',
  y: '67tghu',
  u: '78yhji',
  i: '89ujko',
  o: '90iklp',
  p: '0ol',
  a: 'qwsz',
  s: 'weadzx',
  d: 'erfcxs',
  f: 'rtgvcd',
  g: 'tyhbvf',
  h: 'yujnbg',
  j: 'uikmnh',
  k: 'iolmj',
  l: 'opk',
  z: 'asx',
  x: 'zsdc',
  c: 'xdfv',
  v: 'cfgb',
  b: 'vghn',
  n: 'bhjm',
  m: 'njk',
  '1': '2q',
  '2': '13wq',
  '3': '24ew',
  '4': '35re',
  '5': '46tr',
  '6': '57yt',
  '7': '68uy',
  '8': '79iu',
  '9': '80oi',
  '0': '9po',
};
/** Look-alike ASCII sequences, both directions. */
const ASCII_GLYPHS: [string, string][] = [
  ['o', '0'],
  ['l', '1'],
  ['i', '1'],
  ['l', 'i'],
  ['m', 'rn'],
  ['w', 'vv'],
  ['d', 'cl'],
  ['g', 'q'],
  ['u', 'v'],
  ['e', 'c'],
  ['n', 'm'],
  ['b', '6'],
  ['s', '5'],
  ['z', '2'],
];
/** Latin → visually identical Cyrillic/Greek letters for IDN homographs. */
const IDN_GLYPHS: Record<string, string[]> = {
  a: ['а', 'α'],
  c: ['с'],
  e: ['е'],
  i: ['і'],
  j: ['ј'],
  o: ['о', 'ο'],
  p: ['р'],
  s: ['ѕ'],
  x: ['х'],
  y: ['у'],
  k: ['κ'],
  h: ['һ'],
  d: ['ԁ'],
  n: ['ո'],
  u: ['υ'],
};
const DICTIONARY = ['login', 'secure', 'account', 'support', 'mail', 'verify', 'online', 'help', 'app', 'my'];
const TLDS = [
  'com',
  'net',
  'org',
  'co',
  'io',
  'info',
  'biz',
  'app',
  'dev',
  'xyz',
  'online',
  'site',
  'shop',
  'me',
  'us',
  'uk',
  'co.uk',
  'de',
  'fr',
  'eu',
  'ru',
  'cn',
  'sa',
  'ae',
  'ps',
  'jo',
  'eg',
  'top',
  'live',
  'cc',
];
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** A valid DNS label (and not an accidental punycode prefix). */
const validLabel = (l: string) => LABEL.test(l) && !(l.slice(2, 4) === '--' && !l.startsWith('xn--'));

export function permutations(domain: string): Candidate[] {
  const p = parseDomain(domain, { allowPrivateDomains: false });
  const label = p.domainWithoutSuffix;
  const suffix = p.publicSuffix;
  if (!label || !suffix || label.includes('.')) return [];
  const out = new Map<string, Technique>();
  const add = (l: string, t: Technique, s = suffix) => {
    const name = `${l}.${s}`;
    if (name !== domain && !out.has(name) && validLabel(l)) out.set(name, t);
  };
  const n = label.length;
  for (let i = 0; i < n; i++) {
    const ch = label[i]!;
    const pre = label.slice(0, i);
    const post = label.slice(i + 1);
    if (n > 1) add(pre + post, 'omission');
    add(pre + ch + ch + post, 'repetition');
    if (i < n - 1) add(pre + label[i + 1] + ch + label.slice(i + 2), 'transposition');
    for (const k of KEYBOARD[ch] ?? '') add(pre + k + post, 'replacement');
    for (const k of KEYBOARD[ch] ?? '') add(pre + k + ch + post, 'insertion');
    if (i > 0) add(`${pre}-${ch}${post}`, 'hyphenation');
    for (let bit = 0; bit < 8; bit++) {
      const flipped = String.fromCharCode(ch.charCodeAt(0) ^ (1 << bit));
      if (/^[a-z0-9-]$/.test(flipped)) add(pre + flipped + post, 'bitsquatting');
    }
  }
  for (const [a, b] of ASCII_GLYPHS)
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      let at = label.indexOf(from);
      while (at !== -1) {
        add(label.slice(0, at) + to + label.slice(at + from.length), 'homoglyph');
        at = label.indexOf(from, at + 1);
      }
    }
  for (let i = 0; i < n; i++)
    for (const g of IDN_GLYPHS[label[i]!] ?? []) {
      const ascii = domainToASCII(`${label.slice(0, i)}${g}${label.slice(i + 1)}.${suffix}`);
      if (ascii) {
        const l = ascii.slice(0, ascii.length - suffix.length - 1);
        add(l, 'idn');
      }
    }
  for (const c of 'abcdefghijklmnopqrstuvwxyz0123456789') add(label + c, 'addition');
  for (const w of DICTIONARY) {
    add(`${label}-${w}`, 'dictionary');
    add(`${w}-${label}`, 'dictionary');
    add(label + w, 'dictionary');
  }
  for (const t of TLDS) if (t !== suffix) add(label, 'tld', t);
  // Most convincing first, so a cap keeps the best ones.
  const order: Technique[] = [
    'idn',
    'homoglyph',
    'tld',
    'omission',
    'transposition',
    'repetition',
    'hyphenation',
    'bitsquatting',
    'replacement',
    'dictionary',
    'addition',
    'insertion',
  ];
  return [...out]
    .map(([name, technique]) => ({ name, technique }))
    .sort((x, y) => order.indexOf(x.technique) - order.indexOf(y.technique))
    .slice(0, MAX_CANDIDATES);
}
