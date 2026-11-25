import { beforeEach, describe, expect, it } from 'vitest';
import { api, ApiError, getCsrfToken, setCsrfToken, setFetch } from './api.ts';

type Call = { url: string; init: RequestInit };
let calls: Call[];
function respond(status: number, body: unknown, type = 'application/json') {
  setFetch(async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
  });
}

beforeEach(() => {
  calls = [];
  setCsrfToken(undefined);
});

describe('api client', () => {
  it('prefixes the API path and sends JSON with same-origin credentials', async () => {
    respond(200, { ok: true });
    await api.post('/auth/logout');
    expect(calls[0]!.url).toBe('/api/v1/auth/logout');
    expect(calls[0]!.init.credentials).toBe('same-origin');
    expect((calls[0]!.init.headers as Record<string, string>)['content-type']).toBe('application/json');
  });

  it('captures the CSRF token and sends it on unsafe methods only', async () => {
    respond(200, { csrfToken: 'tok-1' });
    await api.post('/auth/password/login', {});
    expect(getCsrfToken()).toBe('tok-1');
    respond(200, {});
    await api.patch('/me', { theme: 'dark' });
    expect((calls[1]!.init.headers as Record<string, string>)['x-csrf-token']).toBe('tok-1');
    await api.get('/me');
    expect((calls[2]!.init.headers as Record<string, string>)['x-csrf-token']).toBeUndefined();
  });

  it('turns problem+json into ApiError with the stable code', async () => {
    respond(401, { type: 'x', title: 'x', status: 401, code: 'totp_required' }, 'application/problem+json');
    const err = await api.post('/auth/password/login', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('totp_required');
    expect((err as ApiError).status).toBe(401);
  });

  it('maps network failures and non-problem errors', async () => {
    setFetch(async () => {
      throw new TypeError('offline');
    });
    expect(((await api.get('/me').catch((e: unknown) => e)) as ApiError).code).toBe('network');
    respond(502, 'bad gateway', 'text/plain');
    expect(((await api.get('/me').catch((e: unknown) => e)) as ApiError).code).toBe('internal');
  });
});
