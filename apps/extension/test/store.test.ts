import { describe, expect, it } from 'vitest';
import { fetchDigest, normalizeServerUrl, TOKEN_RE } from '../src/store.ts';

const TOKEN = `hirz_pat_${'a'.repeat(43)}`;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('settings', () => {
  it('accepts https servers (http only on localhost) and strips paths', () => {
    expect(normalizeServerUrl(' https://hirz.example.com/accounts?x ')).toBe('https://hirz.example.com');
    expect(normalizeServerUrl('http://localhost:8080/')).toBe('http://localhost:8080');
    expect(normalizeServerUrl('http://hirz.example.com')).toBeNull();
    expect(normalizeServerUrl('https://u:p@hirz.example.com')).toBeNull();
    expect(normalizeServerUrl('javascript:alert(1)')).toBeNull();
    expect(TOKEN_RE.test(TOKEN)).toBe(true);
    expect(TOKEN_RE.test('hirz_cli_x')).toBe(false);
  });
});

describe('digest fetch', () => {
  const s = { serverUrl: 'https://hirz.example.com', token: TOKEN };
  it('sends only the bearer token to the digest endpoint, no cookies', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const r = await fetchDigest(s, (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return json(200, { generatedAt: 1, twofa: {}, passkeys: {}, accounts: [] });
    }) as typeof fetch);
    expect(r).toEqual({ digest: { generatedAt: 1, twofa: {}, passkeys: {}, accounts: [] } });
    expect(seen!.url).toBe('https://hirz.example.com/api/v1/extension/digest');
    expect(seen!.init.credentials).toBe('omit');
    expect((seen!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
  });
  it('maps failures to codes', async () => {
    const f = (res: Response | Error) =>
      (async () => {
        if (res instanceof Error) throw res;
        return res;
      }) as unknown as typeof fetch;
    expect(await fetchDigest(s, f(json(401, {})))).toEqual({ error: 'unauthenticated' });
    expect(await fetchDigest(s, f(json(403, {})))).toEqual({ error: 'forbidden' });
    expect(await fetchDigest(s, f(json(500, {})))).toEqual({ error: 'http_500' });
    expect(await fetchDigest(s, f(json(200, { nope: 1 })))).toEqual({ error: 'bad_response' });
    expect(await fetchDigest(s, f(new Error('offline')))).toEqual({ error: 'network' });
  });
});
