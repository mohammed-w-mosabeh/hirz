import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { generate } from 'otplib';
import { generateKey, wrapKey } from '@hirz/crypto';
import { newId } from '@hirz/db';
import { loadConfig } from '@hirz/shared';
import { buildApp, LOG_SERIALIZERS, REDACT_PATHS } from '../src/app.ts';
import { createContext, type AppContext, type ContextOptions } from '../src/context.ts';
import { Backoff } from '../src/plugins/backoff.ts';
import { SoftAuthenticator } from './authenticator.ts';

export const ORIGIN = 'http://localhost:8080';
export const SETUP_CODE = 'TEST-SETUP-CODE';

export interface Harness {
  app: FastifyInstance;
  ctx: AppContext;
  logs: string[];
  dataDir: string;
  authn: SoftAuthenticator;
  client(): Client;
  close(): Promise<void>;
}

export async function makeHarness(
  env: Record<string, string> = {},
  opts: ContextOptions = {},
): Promise<Harness> {
  const dataDir = mkdtempSync(join(tmpdir(), 'hirz-test-'));
  const config = loadConfig({
    HIRZ_PUBLIC_URL: ORIGIN,
    HIRZ_DATA_DIR: dataDir,
    HIRZ_SETUP_TOKEN: SETUP_CODE,
    HIRZ_LOG_LEVEL: 'trace',
    ...env,
  });
  const ctx = await createContext(config, opts);
  const logs: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk));
      cb();
    },
  });
  const app = await buildApp(ctx, {
    logger: {
      level: 'trace',
      stream,
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      serializers: LOG_SERIALIZERS,
    },
    backoff: new Backoff(),
  });
  await app.ready();
  return {
    app,
    ctx,
    logs,
    dataDir,
    authn: new SoftAuthenticator(ORIGIN, 'localhost'),
    client: () => new Client(app),
    close: async () => {
      await app.close();
      await ctx.close();
    },
  };
}

/** inject() wrapper with a cookie jar, same-origin Origin header and CSRF token handling. */
export class Client {
  readonly cookies = new Map<string, string>();
  csrf: string | undefined;
  origin: string | undefined = ORIGIN;
  /** Source address; the global per-IP rate limit counts per address. */
  remoteAddress: string | undefined;
  private readonly app: FastifyInstance;
  constructor(app: FastifyInstance) {
    this.app = app;
  }

  async req(
    method: string,
    url: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<LightMyRequestResponse> {
    const headers: Record<string, string> = { ...extraHeaders };
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.origin && method !== 'GET') headers.origin = this.origin;
    if (this.csrf && method !== 'GET' && !('x-csrf-token' in headers)) headers['x-csrf-token'] = this.csrf;
    const res = await this.app.inject({
      method: method as 'GET',
      url,
      headers,
      ...(this.remoteAddress ? { remoteAddress: this.remoteAddress } : {}),
      ...(body !== undefined ? { payload: body as object } : method !== 'GET' ? { payload: {} } : {}),
    });
    for (const c of res.cookies as { name: string; value: string; maxAge?: number; expires?: Date }[]) {
      const expired = c.maxAge === 0 || (c.expires && c.expires.getTime() < Date.now()) || c.value === '';
      if (expired) this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
    const json = res.headers['content-type']?.toString().includes('json') ? res.json() : undefined;
    if (json && typeof json.csrfToken === 'string') this.csrf = json.csrfToken;
    return res;
  }
  get = (url: string) => this.req('GET', url);
  post = (url: string, body?: unknown) => this.req('POST', url, body);
  put = (url: string, body?: unknown) => this.req('PUT', url, body);
  patch = (url: string, body?: unknown) => this.req('PATCH', url, body);
}

export async function setupAdmin(h: Harness, c: Client, overrides: Record<string, unknown> = {}) {
  const res = await c.post('/api/v1/setup', {
    setupCode: SETUP_CODE,
    displayName: 'Admin',
    handle: 'admin',
    locale: 'en',
    ...overrides,
  });
  if (res.statusCode !== 200) throw new Error(`setup failed: ${res.body}`);
  return res.json() as { userId: string };
}

export async function registerPasskey(h: Harness, c: Client, prf = true) {
  const opts = (await c.post('/api/v1/auth/passkey/register/options')).json();
  const res = await c.post('/api/v1/auth/passkey/register/verify', {
    response: h.authn.create(opts, { prf }),
    name: 'Laptop',
  });
  if (res.statusCode !== 200) throw new Error(`register failed: ${res.body}`);
  return res.json() as { id: string; prfSupported: boolean; setupComplete: boolean };
}

export async function confirmBackup(h: Harness, c: Client) {
  const key = (await c.get('/api/v1/setup/master-key')).json().masterKey as string;
  const res = await c.post('/api/v1/setup/confirm-key-backup', {
    acknowledged: true,
    lastSix: key.slice(-6),
  });
  if (res.statusCode !== 200) throw new Error(`confirm failed: ${res.body}`);
  return res.json();
}

/** Full passkey setup: returns a logged-in admin client with setup complete. */
export async function completeSetup(h: Harness) {
  const c = h.client();
  const { userId } = await setupAdmin(h, c);
  await registerPasskey(h, c);
  await confirmBackup(h, c);
  return { c, userId };
}

/** A non-admin user with a fresh, re-authenticated session (inserted directly). */
export async function addUser(h: Harness, handle = 'other'): Promise<{ c: Client; userId: string }> {
  const id = newId('usr');
  await h.ctx.users.insert({
    id,
    handle,
    displayName: handle,
    role: 'user',
    locale: 'en',
    timezone: 'UTC',
    theme: 'system',
    numerals: 'latn',
    threatProfile: 'everyday',
    dekWrapped: Buffer.from(
      await wrapKey(h.ctx.keys.kek, await generateKey(), { table: 'users', rowId: id }),
    ),
    csSalt: null,
    csMode: 'none',
    settingsJson: {},
    createdAt: Date.now(),
    lastActiveAt: null,
  });
  const { id: sid, row } = await h.ctx.sessions.create(id, { reauth: true });
  const c = h.client();
  c.cookies.set('hirz_sid', sid);
  c.csrf = row.csrfToken;
  return { c, userId: id };
}

export async function totpNow(secret: string, offsetSeconds = 0) {
  return generate({ secret, epoch: Math.floor(Date.now() / 1000) + offsetSeconds });
}
