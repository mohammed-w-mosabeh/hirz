import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * "No page data leaves the browser" (ADR 0047, pre-launch hardening ADR 0051).
 *
 * 1. Runtime: the real background worker runs against a fake `chrome` and a fetch spy while the user
 *    browses. The only request is the digest GET to the configured server, and nothing about the pages
 *    visited (host, path, query, title) appears in any request's URL, headers or body.
 * 2. Static: the shipped sources contain exactly one network call site (`fetchDigest`) and none of the
 *    other ways a page could send data (XHR, WebSocket, beacon, EventSource, remote script or image,
 *    `chrome.scripting`, content scripts, `externally_connectable`).
 */

const root = new URL('../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');

const SERVER = 'https://hirz.example.test';
const TOKEN = `hirz_pat_${'A'.repeat(43)}`;
const VISITED = [
  'https://secret-bank.example/accounts?iban=DE00123456780000&session=s3cr3t',
  'https://mail.private-clinic.example/inbox/diagnosis-result',
  'http://intranet.corp.example:8080/hr/salary.xlsx',
  'https://github.com/settings/security#recovery',
];
const NEEDLES = [
  'secret-bank',
  'iban',
  's3cr3t',
  'private-clinic',
  'diagnosis',
  'intranet',
  'salary',
  'recovery',
];

type Listener = (...a: never[]) => unknown;

function fakeChrome() {
  const store: Record<string, unknown> = {
    serverUrl: SERVER,
    token: TOKEN,
    digest: {
      twofa: { 'github.com': ['totp'] },
      passkeys: {},
      accounts: [{ domain: 'github.com', tier: 'critical', factors: [] }],
    },
  };
  const listeners: Record<string, Listener[]> = {};
  const on = (name: string) => ({ addListener: (cb: Listener) => (listeners[name] ??= []).push(cb) });
  const tabs = new Map<number, { id: number; url: string; active: boolean }>();
  const chrome = {
    runtime: {
      onInstalled: on('installed'),
      onStartup: on('startup'),
      onMessage: on('message'),
      sendMessage: vi.fn(),
      openOptionsPage: vi.fn(),
    },
    storage: {
      local: {
        get: async (keys: string[]) =>
          Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])),
        set: async (items: Record<string, unknown>) => void Object.assign(store, items),
        remove: async (keys: string[]) => keys.forEach((k) => delete store[k]),
      },
    },
    alarms: { create: vi.fn(), onAlarm: on('alarm') },
    tabs: {
      query: async () => [...tabs.values()].filter((t) => t.active),
      get: async (id: number) => tabs.get(id)!,
      create: vi.fn(),
      onActivated: on('activated'),
      onUpdated: on('updated'),
    },
    action: {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setTitle: vi.fn(),
    },
    permissions: { request: vi.fn(), contains: vi.fn() },
    i18n: { getMessage: (k: string) => k, getUILanguage: () => 'en' },
  };
  const fire = async (name: string, ...args: unknown[]) => {
    for (const cb of listeners[name] ?? []) await (cb as (...a: unknown[]) => unknown)(...args);
    await new Promise((r) => setTimeout(r, 0));
  };
  return { chrome, fire, tabs, store };
}

describe('the background worker sends nothing about the pages you visit', () => {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  beforeEach(() => {
    requests.length = 0;
    vi.resetModules();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: String(input), init });
        return new Response(JSON.stringify({ twofa: {}, passkeys: {}, accounts: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    for (const name of ['XMLHttpRequest', 'WebSocket', 'EventSource']) {
      vi.stubGlobal(name, function () {
        throw new Error(`${name} used`);
      });
    }
  });
  afterEach(() => vi.unstubAllGlobals());

  it('only ever GETs the digest, with no page address in URL, headers or body', async () => {
    const f = fakeChrome();
    vi.stubGlobal('chrome', f.chrome);
    await import('../src/background.ts');

    await f.fire('installed');
    let id = 1;
    for (const url of VISITED) {
      f.tabs.forEach((t) => (t.active = false));
      f.tabs.set(id, { id, url, active: true });
      await f.fire('activated', { tabId: id });
      await f.fire('updated', id, { url }, f.tabs.get(id));
      await f.fire('updated', id, { status: 'complete' }, f.tabs.get(id));
      id++;
    }
    await f.fire('alarm', { name: 'hirz-sync' });
    await f.fire('startup');
    await new Promise((r) => setTimeout(r, 10));

    // The badge did react to the pages (so the test really browsed) ...
    expect(f.chrome.action.setBadgeText).toHaveBeenCalled();
    // ... yet every request is the same digest GET to the configured server.
    expect(requests.length).toBeGreaterThanOrEqual(1);
    for (const r of requests) {
      expect(r.url).toBe(`${SERVER}/api/v1/extension/digest`);
      expect(r.init?.method ?? 'GET').toBe('GET');
      expect(r.init?.body).toBeUndefined();
      expect(r.init?.credentials).toBe('omit');
      const blob = JSON.stringify(r).toLowerCase();
      for (const n of NEEDLES) expect(blob, n).not.toContain(n);
    }
  });

  it('makes no request at all before a server is connected', async () => {
    const f = fakeChrome();
    delete f.store.serverUrl;
    delete f.store.token;
    vi.stubGlobal('chrome', f.chrome);
    await import('../src/background.ts');
    await f.fire('installed');
    f.tabs.set(1, { id: 1, url: VISITED[0]!, active: true });
    await f.fire('activated', { tabId: 1 });
    expect(requests).toEqual([]);
  });
});

describe('the shipped code has one network call site and no other way out', () => {
  const sources = readdirSync(new URL('src/', root))
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .map((f) => ({ f, src: read(`src/${f}`) }));
  const html = ['popup.html', 'options.html'].map((f) => ({ f, src: read(f) }));
  const manifest = JSON.parse(read('public/manifest.json'));

  it('calls fetch only in store.ts fetchDigest, for the digest path', () => {
    const sites = sources.flatMap(({ f, src }) => [...src.matchAll(/\bfetch(?:er)?\s*\(/g)].map(() => f));
    expect(sites).toEqual(['store.ts']);
    expect(read('src/store.ts')).toMatch(/fetcher\(`\$\{s\.serverUrl\}\/api\/v1\/extension\/digest`/);
  });

  it.each([
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'sendBeacon',
    'importScripts',
    'new Image',
    'chrome.scripting',
    'executeScript',
    'chrome.webRequest',
    'chrome.history',
    'chrome.cookies',
    'onMessageExternal',
    'connectExternal',
    'postMessage',
    'eval(',
    'new Function',
  ])('never uses %s', (needle) => {
    for (const { f, src } of [...sources, ...html]) expect(src.includes(needle), `${f}`).toBe(false);
  });

  it('pages load only local scripts and styles', () => {
    for (const { f, src } of html) {
      for (const m of src.matchAll(/\b(?:src|href)="([^"]+)"/g))
        expect(m[1], f).not.toMatch(/^(https?:)?\/\//);
    }
  });

  it('declares no content scripts, web-accessible resources or external connections', () => {
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
    expect(manifest.externally_connectable).toBeUndefined();
    expect(manifest.host_permissions).toBeUndefined();
    // `tabs` is the one sensitive permission: the badge needs the active tab's address without a click.
    expect(manifest.permissions.sort()).toEqual(['alarms', 'storage', 'tabs']);
    expect(manifest.content_security_policy.extension_pages).toBe(
      "script-src 'self'; object-src 'none'; base-uri 'none'",
    );
  });
});
