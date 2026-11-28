import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { randomBytes, toBase64Url } from '@hirz/crypto';
import { loadConfig } from '@hirz/shared';
import { buildApp } from '../src/app.ts';
import { createContext, generateSetupCode, MasterKeyMismatchError } from '../src/context.ts';
import { resolveMasterKey } from '../src/keys.ts';
import { Backoff } from '../src/plugins/backoff.ts';
import { makeHarness, ORIGIN, type Harness } from './harness.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'hirz-plat-'));
let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('master key (ADR 0003)', () => {
  it('generates a 0600 key file on first run and reuses it', async () => {
    const dataDir = tmp();
    const config = loadConfig({ HIRZ_PUBLIC_URL: ORIGIN, HIRZ_DATA_DIR: dataDir });
    const a = await resolveMasterKey(config);
    expect(a.source).toBe('data-dir');
    expect(statSync(join(dataDir, 'master.key')).mode & 0o777).toBe(0o600);
    const b = await resolveMasterKey(config);
    expect(b.key).toEqual(a.key);
  });

  it('accepts env and file keys and rejects malformed ones', async () => {
    const key = toBase64Url(await randomBytes(32));
    const env = await resolveMasterKey(loadConfig({ HIRZ_PUBLIC_URL: ORIGIN, HIRZ_MASTER_KEY: key }));
    expect(env.source).toBe('env');
    const f = join(tmp(), 'k');
    writeFileSync(f, `${key}\n`);
    expect(
      (await resolveMasterKey(loadConfig({ HIRZ_PUBLIC_URL: ORIGIN, HIRZ_MASTER_KEY_FILE: f }))).source,
    ).toBe('file');
    await expect(
      resolveMasterKey(loadConfig({ HIRZ_PUBLIC_URL: ORIGIN, HIRZ_MASTER_KEY: 'c2hvcnQ' })),
    ).rejects.toThrow(/32 bytes/);
    await expect(
      resolveMasterKey(loadConfig({ HIRZ_PUBLIC_URL: ORIGIN, HIRZ_MASTER_KEY: '!!' })),
    ).rejects.toThrow(/base64/);
    await expect(
      resolveMasterKey(loadConfig({ HIRZ_PUBLIC_URL: ORIGIN, HIRZ_MASTER_KEY_FILE: '/nonexistent/k' })),
    ).rejects.toThrow(/does not exist/);
  });

  it('refuses to start with the wrong master key for an existing database', async () => {
    const dataDir = tmp();
    const ctx = await createContext(loadConfig({ HIRZ_PUBLIC_URL: ORIGIN, HIRZ_DATA_DIR: dataDir }));
    await ctx.close();
    const other = toBase64Url(await randomBytes(32));
    await expect(
      createContext(loadConfig({ HIRZ_PUBLIC_URL: ORIGIN, HIRZ_DATA_DIR: dataDir, HIRZ_MASTER_KEY: other })),
    ).rejects.toBeInstanceOf(MasterKeyMismatchError);
  });

  it('persists data across restarts (same data dir)', async () => {
    const dataDir = tmp();
    const config = loadConfig({ HIRZ_PUBLIC_URL: ORIGIN, HIRZ_DATA_DIR: dataDir });
    const a = await createContext(config);
    await a.audit.append({ action: 'test.before_restart' });
    await a.close();
    const b = await createContext(config);
    expect((await b.audit.list()).map((e) => e.action)).toContain('test.before_restart');
    expect((await b.audit.verifyChain()).valid).toBe(true);
    await b.close();
  });
});

describe('setup code (ADR 0007)', () => {
  it('uses an unambiguous alphabet', () => {
    expect(generateSetupCode()).toMatch(/^[A-HJ-NP-Z2-9]{10}$/);
  });
});

describe('backoff', () => {
  it('locks after free attempts, doubles, and resets on success', () => {
    let now = 0;
    const b = new Backoff(() => now);
    for (let i = 0; i < 3; i++) b.fail('k');
    expect(() => b.check('k')).not.toThrow();
    b.fail('k');
    expect(() => b.check('k')).toThrow();
    now += 2001;
    expect(() => b.check('k')).not.toThrow();
    b.fail('k');
    now += 2001;
    expect(() => b.check('k')).toThrow(); // now 4s
    b.succeed('k');
    expect(() => b.check('k')).not.toThrow();
  });
});

describe('HTTP platform', () => {
  it('serves health, OpenAPI and strict security headers', async () => {
    h = await makeHarness();
    const res = await h.app.inject({ url: '/api/v1/health' });
    expect(res.json()).toEqual({ status: 'ok' });
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    // WASM compilation only (libsodium Argon2id, ADR 0012); never JS eval or inline script.
    expect(res.headers['content-security-policy']).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(res.headers['content-security-policy']).not.toMatch(/\s'unsafe-(eval|inline)'/);
    expect(res.headers['content-security-policy']).toContain("require-trusted-types-for 'script'");
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['strict-transport-security']).toBeUndefined(); // http public URL
    const oa = (await h.app.inject({ url: '/api/v1/openapi.json' })).json();
    expect(oa.openapi).toMatch(/^3\./);
    expect(Object.keys(oa.paths)).toContain('/api/v1/setup');
    const nf = await h.app.inject({ url: '/api/v1/nope' });
    expect(nf.statusCode).toBe(404);
    expect(nf.headers['content-type']).toContain('application/problem+json');
  });

  it('sends HSTS behind https and serves the SPA with fallback', async () => {
    const web = tmp();
    writeFileSync(join(web, 'index.html'), '<!doctype html><title>Hirz</title>');
    mkdirSync(join(web, 'assets'));
    writeFileSync(join(web, 'assets', 'app.js'), 'console.log(1)');
    const config = loadConfig({
      HIRZ_PUBLIC_URL: 'https://hirz.example.com',
      HIRZ_DATA_DIR: tmp(),
      HIRZ_WEB_DIR: web,
      HIRZ_LOG_LEVEL: 'silent',
    });
    const ctx = await createContext(config);
    const app = await buildApp(ctx);
    try {
      const root = await app.inject({ url: '/' });
      expect(root.statusCode).toBe(200);
      expect(root.body).toContain('<title>Hirz</title>');
      const page = await app.inject({ url: '/settings/security' });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('<title>Hirz</title>');
      expect(page.headers['strict-transport-security']).toContain('max-age=');
      const asset = await app.inject({ url: '/assets/app.js' });
      expect(asset.headers['cache-control']).toContain('immutable');
      expect((await app.inject({ url: '/api/v1/missing' })).statusCode).toBe(404);
    } finally {
      await app.close();
      await ctx.close();
    }
  });
});
