import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pluginManifestSchema, type IdentityList, type ProviderList } from '@hirz/shared';
import type { TransportRequest, TransportResponse } from '../src/egress/transport.ts';
import { extractNames } from '../src/provider-plugins/breach.ts';
import { PluginRegistry } from '../src/provider-plugins/registry.ts';
import { completeSetup, makeHarness, type Harness } from './harness.ts';

/** Provider plugins (ADR 0044): declarative manifests, egress-gated, off by default. */

const KEY = 'plugin-key-MARKER-5d0c19';
const manifest = (over: Record<string, unknown> = {}) => ({
  hirzPlugin: 1,
  id: 'leakcheck',
  kind: 'breach_account',
  name: { en: 'Leak Check', ar: 'فحص التسريب' },
  purpose: { en: 'Checks your email addresses against a breach index.' },
  sends: { en: 'Your email addresses.' },
  hosts: ['api.leakcheck.example'],
  termsUrl: 'https://leakcheck.example/terms',
  apiKey: 'required',
  rateLimitMs: 250,
  request: {
    url: 'https://api.leakcheck.example/v2/lookup?email={email}',
    headers: { 'X-Api-Key': '{apiKey}' },
  },
  response: { notFound: [404], breachNames: 'result[].source.name' },
  ...over,
});
const req = (over: Record<string, unknown>) => ({ ...manifest().request, ...over });
const problem = (m: unknown) => {
  const r = pluginManifestSchema.safeParse(m);
  return r.success ? null : r.error.issues.map((i) => i.message).join('; ');
};

describe('manifest validation', () => {
  it('accepts a well-formed manifest', () => {
    expect(problem(manifest())).toBeNull();
    expect(problem(manifest({ apiKey: 'none', request: req({ headers: {} }) }))).toBeNull();
  });

  it.each([
    ['plain http', { request: req({ url: 'http://api.leakcheck.example/v2/{email}' }) }],
    ['host not listed', { request: req({ url: 'https://other.example/v2/{email}' }) }],
    ['email in the host', { request: req({ url: 'https://{email}.leakcheck.example/x' }) }],
    ['no email', { request: req({ url: 'https://api.leakcheck.example/v2/x' }) }],
    ['email twice', { request: req({ url: 'https://api.leakcheck.example/{email}/{email}' }) }],
    ['other placeholder', { request: req({ url: 'https://api.leakcheck.example/{email}?k={apiKey}' }) }],
    ['odd port', { request: req({ url: 'https://api.leakcheck.example:8443/{email}' }) }],
    ['credentials', { request: req({ url: 'https://u:p@api.leakcheck.example/{email}' }) }],
    ['IP host', { hosts: ['10.0.0.1'], request: req({ url: 'https://10.0.0.1/{email}' }) }],
    ['local host', { hosts: ['nas.local'], request: req({ url: 'https://nas.local/{email}' }) }],
    ['single label', { hosts: ['router'], request: req({ url: 'https://router/{email}' }) }],
    ['forbidden header', { request: req({ headers: { Cookie: '{apiKey}' } }) }],
    ['header injection', { request: req({ headers: { 'X-Api-Key': '{apiKey}\r\nX: y' } }) }],
    ['email in a header', { request: req({ headers: { 'X-Api-Key': '{apiKey}', 'X-E': '{email}' } }) }],
    ['key required but unused', { request: req({ headers: {} }) }],
    ['key used but none', { apiKey: 'none' }],
    ['unknown field', { script: 'alert(1)' }],
    ['unknown kind', { kind: 'webhook' }],
    ['bad path', { response: { breachNames: 'a..b' } }],
    ['http terms', { termsUrl: 'http://leakcheck.example/terms' }],
    ['too fast', { rateLimitMs: 10 }],
    ['bad id', { id: 'Leak Check' }],
  ])('rejects %s', (_label, over) => {
    expect(problem(manifest(over))).not.toBeNull();
  });
});

describe('name extraction', () => {
  it('follows paths through objects and arrays', () => {
    const body = { result: [{ source: { name: 'A' } }, { source: { name: ' B ' } }, { source: {} }] };
    expect(extractNames(body, 'result[].source.name')).toEqual(['A', 'B']);
    expect(extractNames({ breaches: [['X', 'Y'], ['X']] }, 'breaches[][]')).toEqual(['X', 'Y']);
    expect(extractNames(['P', 3, null, 'Q'], '[]')).toEqual(['P', 'Q']);
    expect(extractNames({}, 'result[].name')).toEqual([]);
  });

  it('fails loudly when the shape changed, and ignores inherited properties', () => {
    expect(() => extractNames({ result: 'nope' }, 'result[].name')).toThrow();
    expect(extractNames(JSON.parse('{"a":{}}'), 'a.constructor')).toEqual([]);
    expect(extractNames({ a: ['x'.repeat(500), 'ok'] }, 'a[]')).toEqual(['ok']);
  });
});

describe('loading a plugin directory', () => {
  it('loads good manifests and reports bad ones without failing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hirz-plugins-'));
    writeFileSync(join(dir, 'a-good.json'), JSON.stringify(manifest()));
    writeFileSync(join(dir, 'b-dup.json'), JSON.stringify(manifest()));
    writeFileSync(join(dir, 'c-broken.json'), '{ not json');
    writeFileSync(join(dir, 'd-invalid.json'), JSON.stringify(manifest({ hosts: [] })));
    writeFileSync(join(dir, 'e-big.json'), ' '.repeat(70_000));
    writeFileSync(join(dir, 'f-ignored.txt'), 'x');
    mkdirSync(join(dir, 'g-dir.json'));
    symlinkSync(join(dir, 'a-good.json'), join(dir, 'h-link.json'));
    const reg = await PluginRegistry.load(dir);
    expect(reg.list().map((p) => p.id)).toEqual(['plugin:leakcheck']);
    expect(reg.errors.map((e) => e.file)).toEqual([
      'b-dup.json',
      'c-broken.json',
      'd-invalid.json',
      'e-big.json',
      'g-dir.json',
      'h-link.json',
    ]);
    expect(reg.def('plugin:leakcheck')).toMatchObject({ personal: true, termsVerified: false });
  });

  it('treats a missing directory as no plugins', async () => {
    const reg = await PluginRegistry.load(join(tmpdir(), 'hirz-no-such-dir-x9'));
    expect(reg.list()).toEqual([]);
    expect(reg.errors).toEqual([]);
  });
});

describe('a breach plugin end to end', () => {
  let h: Harness;
  afterEach(async () => h?.close());

  const json = (status: number, body: unknown): TransportResponse => ({
    status,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(body)),
  });

  async function setup() {
    const calls: TransportRequest[] = [];
    const plugins = new PluginRegistry();
    expect(plugins.add(manifest(), 'leakcheck.json')).toBeNull();
    expect(plugins.add({ ...manifest(), id: 'Bad' }, 'bad.json')).not.toBeNull();
    plugins.errors.push({ file: 'bad.json', error: 'id: invalid' });
    h = await makeHarness(
      {},
      {
        plugins,
        transport: async (r) => {
          calls.push(r);
          if (r.url.hostname !== 'api.leakcheck.example') return json(500, {});
          if (r.headers['x-api-key'] !== KEY) return json(401, {});
          const email = r.url.searchParams.get('email');
          return email === 'found@example.test'
            ? json(200, { result: [{ source: { name: 'ExampleCorp' } }, { source: { name: 'Adobe' } }] })
            : json(404, {});
        },
      },
    );
    const { c } = await completeSetup(h);
    return { c, calls };
  }

  it('is listed off by default with its own strings; errors only for admins', async () => {
    const { c } = await setup();
    const list = (await c.get('/api/v1/providers')).json() as ProviderList;
    const p = list.providers.find((x) => x.id === 'plugin:leakcheck')!;
    expect(p).toMatchObject({
      enabled: false,
      personal: true,
      termsVerified: false,
      category: 'breaches',
      hosts: ['api.leakcheck.example'],
      plugin: { kind: 'breach_account', name: { en: 'Leak Check' } },
    });
    expect(list.pluginErrors).toEqual([{ file: 'bad.json', error: 'id: invalid' }]);
    expect((await c.put('/api/v1/admin/providers/plugin:nope', { enabled: true })).statusCode).toBe(400);
  });

  it('needs its key, then checks an identity through egress only', async () => {
    const { c, calls } = await setup();
    const put = (body: object) =>
      c.put(`/api/v1/admin/providers/${encodeURIComponent('plugin:leakcheck')}`, body);
    expect((await put({ enabled: true })).json().code).toBe('provider_key_required');
    expect((await put({ enabled: true, apiKey: KEY })).statusCode).toBe(200);

    const idn = (await c.post('/api/v1/identities', { type: 'email', value: 'found@example.test' })).json();
    const ids = (await c.get('/api/v1/identities')).json() as IdentityList;
    expect(ids.checkProvider).toBe('plugin:leakcheck');
    await h.ctx.breachService.checkIdentity(idn.id);

    const call = calls.find((r) => r.url.hostname === 'api.leakcheck.example')!;
    expect(call.url.href).toBe('https://api.leakcheck.example/v2/lookup?email=found%40example.test');
    expect(call.provider).toBe('plugin:leakcheck');
    const breaches = (await c.get('/api/v1/breaches')).json();
    expect(breaches.breaches.map((b: { breach: { name: string } }) => b.breach.name).sort()).toEqual([
      'Adobe',
      'ExampleCorp',
    ]);
    expect(breaches.breaches.every((b: { provider: string }) => b.provider === 'plugin:leakcheck')).toBe(
      true,
    );
    expect(h.logs.join('\n')).not.toContain(KEY);

    // Turning it off stops all traffic: no provider, nothing sent.
    await put({ enabled: false });
    const before = calls.length;
    expect(((await c.get('/api/v1/identities')).json() as IdentityList).checkProvider).toBeNull();
    await h.ctx.breachService.checkIdentity(idn.id);
    expect(calls.length).toBe(before);
  });

  it('defers to a built-in breach provider when one is on', async () => {
    const { c } = await setup();
    await h.ctx.providers.update('plugin:leakcheck', { enabled: true, apiKey: KEY }, 'test');
    await h.ctx.providers.update('xposedornot', { enabled: true }, 'test');
    expect(((await c.get('/api/v1/identities')).json() as IdentityList).checkProvider).toBe('xposedornot');
  });
});
