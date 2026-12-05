// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Browser-side helpers: Trusted Types policy, session/CSRF bootstrap, locale, theme, OIDC result. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  localStorage.clear();
});

describe('Trusted Types default policy', () => {
  it('allows same-origin script URLs only and refuses every HTML or script sink', async () => {
    let rules: Record<string, (s: string) => string> = {};
    vi.stubGlobal('trustedTypes', {
      createPolicy: (name: string, r: typeof rules) => ((rules = r), expect(name).toBe('default')),
    });
    const { installTrustedTypesPolicy } = await import('../trusted-types.ts');
    installTrustedTypesPolicy();
    expect(rules.createScriptURL!('/sw.js')).toBe(`${location.origin}/sw.js`);
    expect(() => rules.createScriptURL!('https://evil.example/x.js')).toThrow(/cross-origin/);
    expect(() => rules.createScriptURL!('//evil.example/x.js')).toThrow();
    expect(() => rules.createHTML!('<img onerror=1>')).toThrow();
    expect(() => rules.createScript!('alert(1)')).toThrow();
  });

  it('is a no-op where Trusted Types are unsupported', async () => {
    const { installTrustedTypesPolicy } = await import('../trusted-types.ts');
    expect(() => installTrustedTypesPolicy()).not.toThrow();
  });
});

describe('session bootstrap', () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('fetchMe stores the CSRF token, and forgets it on 401', async () => {
    const api = await import('./api.ts');
    const q = await import('./queries.ts');
    api.setFetch(async () => json(200, { csrfToken: 'csrf-1', user: { id: 'u' } }));
    expect((await q.fetchMe())?.csrfToken).toBe('csrf-1');
    expect(api.getCsrfToken()).toBe('csrf-1');
    api.setFetch(async () =>
      json(401, { type: 'about:blank', title: 'x', status: 401, code: 'unauthenticated' }),
    );
    expect(await q.fetchMe()).toBeNull();
    expect(api.getCsrfToken()).toBeUndefined();
    api.setFetch(async () => json(500, { type: 'about:blank', title: 'x', status: 500, code: 'internal' }));
    await expect(q.fetchMe()).rejects.toMatchObject({ code: 'internal' });
  });

  it('never retries client errors, retries server errors and network failures twice', async () => {
    const { ApiError } = await import('./api.ts');
    const { queryClient } = await import('./queries.ts');
    const retry = queryClient.getDefaultOptions().queries!.retry as (n: number, e: unknown) => boolean;
    expect(retry(0, new ApiError('forbidden', 403))).toBe(false);
    expect(retry(0, new ApiError('internal', 500))).toBe(true);
    expect(retry(0, new ApiError('network', 0))).toBe(true);
    expect(retry(2, new ApiError('internal', 500))).toBe(false);
  });

  it('status and lookup queries hit their endpoints', async () => {
    const api = await import('./api.ts');
    const q = await import('./queries.ts');
    const paths: string[] = [];
    api.setFetch(async (u) => (paths.push(String(u)), json(200, {})));
    await q.fetchStatus();
    await q.brandingQuery.queryFn();
    await q.providersQuery.queryFn();
    await q.householdQuery.queryFn();
    expect(paths).toEqual([
      '/api/v1/setup/status',
      '/api/v1/branding',
      '/api/v1/providers',
      '/api/v1/household',
    ]);
  });
});

describe('locale', () => {
  beforeEach(() => localStorage.clear());

  it('prefers a saved supported locale, then the first browser language Hirz has', async () => {
    const { initialLocale } = await import('./i18n.ts');
    localStorage.setItem('hirz.locale', 'ar');
    expect(initialLocale()).toBe('ar');
    localStorage.setItem('hirz.locale', 'xx');
    vi.stubGlobal('navigator', { languages: ['zz-ZZ', 'ar-EG', 'en-US'], language: 'zz' });
    expect(initialLocale()).toBe('ar');
    vi.stubGlobal('navigator', { languages: [], language: 'zz' });
    expect(initialLocale()).toBe('en');
  });

  it('initialises i18next and switches direction with the language', async () => {
    const { initI18n, changeLocale } = await import('./i18n.ts');
    const i18n = await initI18n();
    expect(document.documentElement.dir).toBe('ltr');
    await changeLocale('ar');
    expect(i18n.language).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(localStorage.getItem('hirz.locale')).toBe('ar');
  });
});

describe('theme and OIDC result', () => {
  it('stores the theme and follows the system preference', async () => {
    let dark = true;
    const listeners: (() => void)[] = [];
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return dark;
      },
      addEventListener: (_: string, cb: () => void) => listeners.push(cb),
    }));
    window.matchMedia = globalThis.matchMedia;
    const t = await import('./theme.ts');
    expect(t.storedTheme()).toBe('system');
    t.applyTheme('system');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    t.watchSystemTheme();
    dark = false;
    listeners.forEach((l) => l());
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    t.applyTheme('dark');
    expect(t.storedTheme()).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    localStorage.setItem('hirz.theme', '<script>');
    expect(t.storedTheme()).toBe('system');
  });

  it('accepts only known OIDC results from the query string', async () => {
    const { oidcResult } = await import('./oidc.ts');
    history.replaceState(null, '', '/settings?oidc=linked');
    expect(oidcResult()).toBe('linked');
    history.replaceState(null, '', '/settings?oidc=<img>');
    expect(oidcResult()).toBeNull();
    history.replaceState(null, '', '/settings');
    expect(oidcResult()).toBeNull();
  });
});
