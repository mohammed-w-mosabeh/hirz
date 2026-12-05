// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Popup and options pages (ADR 0047): connecting asks for host access to the one server origin only,
 * refuses plain http (except localhost) and malformed tokens before any request, never renders server or
 * page text as HTML, and disconnecting deletes the token and the digest.
 */

const body = (f: string) =>
  readFileSync(join(import.meta.dirname, '..', f), 'utf8')
    .match(/<body[^>]*>([\s\S]*)<\/body>/)![1]!
    .replace(/<script[\s\S]*?<\/script>/g, '');
const TOKEN = `hirz_pat_${'B'.repeat(43)}`;
const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeChrome(
  store: Record<string, unknown>,
  opts: { granted?: boolean; lang?: string; tabUrl?: string } = {},
) {
  const c = {
    store,
    i18n: {
      getMessage: (k: string, subs?: string | string[]) => (subs ? `${k}(${[subs].flat().join(',')})` : k),
      getUILanguage: () => opts.lang ?? 'en',
    },
    storage: {
      local: {
        get: async (keys: string[]) =>
          Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])),
        set: async (items: Record<string, unknown>) => void Object.assign(store, items),
        remove: async (keys: string[]) => keys.forEach((k) => delete store[k]),
      },
    },
    permissions: { request: vi.fn(async () => opts.granted ?? true), contains: vi.fn() },
    runtime: { openOptionsPage: vi.fn(async () => {}), sendMessage: vi.fn(async () => true) },
    tabs: { query: async () => [{ id: 1, url: opts.tabUrl ?? 'https://github.com/login', active: true }] },
  };
  vi.stubGlobal('chrome', c);
  return c;
}

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe('options page', () => {
  let fetches: string[];
  beforeEach(() => {
    document.body.innerHTML = body('options.html');
    fetches = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        fetches.push(url);
        expect(init.credentials).toBe('omit');
        return new Response(JSON.stringify({ twofa: {}, passkeys: {}, accounts: [{ domain: 'a.test' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
  });
  const submit = async (server: string, token: string) => {
    (document.getElementById('server') as HTMLInputElement).value = server;
    (document.getElementById('token') as HTMLInputElement).value = token;
    document.getElementById('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    await flush();
    return document.getElementById('status')!.textContent;
  };

  it('fills localized strings and the saved server, RTL for Arabic', async () => {
    fakeChrome({ serverUrl: 'https://hirz.example.test' }, { lang: 'ar' });
    await import('../src/options.ts');
    await flush();
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.querySelector('h1')!.textContent).toBe('optionsTitle');
    expect((document.getElementById('server') as HTMLInputElement).value).toBe('https://hirz.example.test');
  });

  it('refuses http, credentials in the URL and malformed tokens without any request', async () => {
    const c = fakeChrome({});
    await import('../src/options.ts');
    expect(await submit('http://hirz.example.test', TOKEN)).toBe('badUrl');
    expect(await submit('https://u:p@hirz.example.test', TOKEN)).toBe('badUrl');
    expect(await submit('https://hirz.example.test', 'hirz_pat_short')).toBe('badToken');
    expect(fetches).toEqual([]);
    expect(c.permissions.request).not.toHaveBeenCalled();
  });

  it('asks for exactly the server origin; refusing permission stops there', async () => {
    const c = fakeChrome({}, { granted: false });
    await import('../src/options.ts');
    expect(await submit('https://hirz.example.test/some/path?x=1', TOKEN)).toBe('noPermission');
    expect(c.permissions.request).toHaveBeenCalledWith({ origins: ['https://hirz.example.test/*'] });
    expect(fetches).toEqual([]);
  });

  it('connects, stores the token locally, clears the field; disconnect removes everything', async () => {
    const c = fakeChrome({});
    await import('../src/options.ts');
    expect(await submit('http://localhost:8080', TOKEN)).toBe('connected(1)');
    expect(fetches).toEqual(['http://localhost:8080/api/v1/extension/digest']);
    expect(c.store).toMatchObject({ serverUrl: 'http://localhost:8080', token: TOKEN });
    expect((document.getElementById('token') as HTMLInputElement).value).toBe('');
    document.getElementById('disconnect')!.click();
    await flush();
    expect(Object.keys(c.store)).toEqual([]);
    expect(document.getElementById('status')!.textContent).toBe('disconnected');
  });

  it('shows the server’s error code when the digest fetch fails', async () => {
    fakeChrome({});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 403 })),
    );
    await import('../src/options.ts');
    expect(await submit('https://hirz.example.test', TOKEN)).toBe('connectFailed(forbidden)');
  });
});

describe('popup', () => {
  beforeEach(() => {
    document.body.innerHTML = body('popup.html');
  });
  const text = () => document.getElementById('root')!.textContent;

  it('offers to connect when not connected', async () => {
    const c = fakeChrome({});
    await import('../src/popup.ts');
    await flush();
    expect(text()).toContain('notConnected');
    document.querySelector('button')!.click();
    expect(c.runtime.openOptionsPage).toHaveBeenCalled();
  });

  it('judges the current tab from the local digest, rendering text only', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    fakeChrome({
      serverUrl: 'https://hirz.example.test',
      token: TOKEN,
      syncedAt: Date.now(),
      digest: {
        twofa: { 'github.com': ['totp', 'hardware_key'] },
        passkeys: { 'github.com': 'passwordless' },
        accounts: [{ domain: 'github.com', tier: 'critical', methods: [], label: evil }],
      },
    });
    await import('../src/popup.ts');
    await flush();
    expect(document.querySelector('h1')!.textContent).toBe('github.com');
    expect(text()).toContain('advice_add_2fa');
    expect(text()).toContain('siteOffers(methodTotp, methodKey)');
    expect(text()).toContain('passkeysLogin');
    expect(text()).toContain('youUseNone');
    expect(document.querySelector('img')).toBeNull();
    const a = document.querySelector('a')!;
    expect(a.href).toBe('https://hirz.example.test/accounts');
    expect(a.rel).toBe('noopener noreferrer');
  });

  it('handles a non-web tab, a pending sync and refresh', async () => {
    const c = fakeChrome(
      { serverUrl: 'https://hirz.example.test', token: TOKEN, error: 'network' },
      { tabUrl: 'chrome://settings' },
    );
    await import('../src/popup.ts');
    await flush();
    expect(text()).toContain('syncFailed(network)');
    c.store.digest = { twofa: {}, passkeys: {}, accounts: [] };
    document.querySelector('button.link')!.dispatchEvent(new Event('click'));
    await flush();
    await flush();
    expect(c.runtime.sendMessage).toHaveBeenCalledWith('sync');
    expect(text()).toContain('notAWebsite');
  });

  it('a site with a second factor in use and no directory entry', async () => {
    fakeChrome(
      {
        serverUrl: 'https://hirz.example.test',
        token: TOKEN,
        digest: {
          twofa: {},
          passkeys: { 'example.com': 'second_factor' },
          accounts: [{ domain: 'example.com', tier: 'low', methods: ['sms', 'weird'] }],
        },
      },
      { tabUrl: 'https://mail.example.com/' },
    );
    await import('../src/popup.ts');
    await flush();
    expect(text()).toContain('siteNotListed');
    expect(text()).toContain('passkeys2fa');
    expect(text()).toContain('youUse(methodSms, methodOther)');
  });
});
