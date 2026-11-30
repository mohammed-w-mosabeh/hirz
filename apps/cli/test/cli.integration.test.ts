import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deviceWrappingKey,
  newClientSecret,
  newSalt,
  passphraseWrappingKey,
  wrapClientSecret,
} from '@hirz/analysis';
import { toBase64Url } from '@hirz/crypto';
import { parseExport } from '@hirz/importers';
import { completeSetup, makeHarness, ORIGIN, type Client, type Harness } from '../../server/test/harness.ts';
import type { Deps } from '../src/deps.ts';
import { main } from '../src/main.ts';

/** `hirz` against an in-process server with fake vendor CLIs (ADR 0020). */

const FIX = join(import.meta.dirname, '../../../packages/importers/fixtures');
const PASSPHRASE = 'cli test analysis passphrase';
const KP_PASSWORD = 'kp-db-password';
const OP_ITEMS = [
  {
    id: 'op1',
    title: 'Shop',
    category: 'LOGIN',
    fields: [
      { id: 'username', type: 'STRING', purpose: 'USERNAME', value: 'op-user-fixture' },
      { id: 'password', type: 'CONCEALED', purpose: 'PASSWORD', value: 'Op-Fixture-Secret-9' },
    ],
    urls: [{ primary: true, href: 'https://shop.example.com' }],
  },
];

let h: Harness;
let admin: Client;
let userId: string;
let dir: string;
let sent: string[];
let out: string[];
let err: string[];
let env: NodeJS.ProcessEnv;

/** fetch → app.inject, recording every request (URL + body) for the leak checks. */
function fetchVia(app: Harness['app'], log: string[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    const body = typeof init?.body === 'string' ? init.body : undefined;
    log.push(`${init?.method ?? 'GET'} ${u.pathname}\n${JSON.stringify(init?.headers ?? {})}\n${body ?? ''}`);
    const res = await app.inject({
      method: (init?.method ?? 'GET') as 'GET',
      url: u.pathname + u.search,
      headers: init?.headers as Record<string, string>,
      ...(body !== undefined ? { payload: body } : {}),
    });
    const headers = new Headers();
    for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') headers.set(k, v);
    return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
  }) as typeof fetch;
}

function script(name: string, body: string): string {
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

const run = (...argv: string[]) => {
  const deps: Deps = {
    env,
    fetch: fetchVia(h.app, sent),
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    prompt: async () => '',
    isTTY: false,
  };
  return main(argv, deps);
};

/** What the browser does in Settings → Command line: device key, device wrap, enrolment code. */
async function enrolmentCode(cs: Uint8Array | null, name = 'Laptop'): Promise<{ file: string; key: string }> {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const wrapped = cs ? await wrapClientSecret(await deviceWrappingKey(key), cs, userId, 'device') : undefined;
  const res = await admin.post('/api/v1/cli/devices', { name, ...(wrapped ? { wrapped } : {}) });
  expect(res.statusCode, res.body).toBe(200);
  const file = join(dir, `${name}.code`);
  writeFileSync(file, `${res.json().enrollToken}.${toBase64Url(key)}\n`);
  return { file, key: toBase64Url(key) };
}

async function fixtureSecrets(): Promise<string[]> {
  const out: string[] = [];
  for (const [f, s] of [
    ['chromium.csv', 'chromium'],
    ['bitwarden.json', 'bitwarden'],
    ['keepassxc.csv', 'keepassxc'],
  ] as const) {
    const p = await parseExport(new Uint8Array(readFileSync(join(FIX, f))), s);
    for (const i of p.items)
      out.push(...[i.password, i.username].filter((v): v is string => !!v && v.length >= 6));
  }
  return [
    ...out,
    'Fixture-Bank-Pw-2',
    'alice@example.com',
    'Op-Fixture-Secret-9',
    'op-user-fixture',
    PASSPHRASE,
    KP_PASSWORD,
  ];
}

let cs: Uint8Array;
beforeEach(async () => {
  h = await makeHarness();
  ({ c: admin, userId } = await completeSetup(h));
  dir = mkdtempSync(join(tmpdir(), 'hirz-cli-it-'));
  sent = [];
  out = [];
  err = [];
  // The browser sets up vault analysis with a passphrase.
  cs = newClientSecret();
  const salt = newSalt();
  const wrapped = await wrapClientSecret(
    await passphraseWrappingKey(PASSPHRASE, salt),
    cs,
    userId,
    'passphrase',
  );
  await admin.post('/api/v1/me/client-secret/wraps', {
    kind: 'passphrase',
    credentialId: null,
    salt: toBase64Url(salt),
    wrapped,
  });
  writeFileSync(join(dir, 'pp'), `${PASSPHRASE}\n`);
  writeFileSync(join(dir, 'kp'), `${KP_PASSWORD}\n`);
  writeFileSync(join(dir, 'op-items.json'), JSON.stringify(OP_ITEMS));
  env = {
    PATH: process.env.PATH,
    HIRZ_DEVICE_FILE: join(dir, 'device.json'),
    HIRZ_BW_BIN: script(
      'bw',
      `const a=process.argv.slice(2).join(' ');
if(a==='status'){console.log(JSON.stringify({status:process.env.FAKE_BW_STATUS||'unlocked'}));process.exit(0)}
if(a==='export --format json --raw'){process.stdout.write(require('fs').readFileSync(${JSON.stringify(join(FIX, 'bitwarden.json'))}));process.exit(0)}
process.exit(9)`,
    ),
    HIRZ_KEEPASSXC_BIN: script(
      'keepassxc-cli',
      `const a=process.argv.slice(2);let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
if(a.slice(0,4).join(' ')!=='export -q -f csv'){process.exit(8)}
if(s.trim()!==${JSON.stringify(KP_PASSWORD)}){process.stderr.write('Error while reading the database: Invalid credentials were provided, please try again. abcdefghijklmnopqrstuvwxyz\\n');process.exit(1)}
process.stdout.write(require('fs').readFileSync(${JSON.stringify(join(FIX, 'keepassxc.csv'))}))})`,
    ),
    HIRZ_OP_BIN: script(
      'op',
      `const a=process.argv.slice(2).join(' ');const items=JSON.parse(require('fs').readFileSync(${JSON.stringify(join(dir, 'op-items.json'))},'utf8'));
if(a==='item list --categories Login --format json'){console.log(JSON.stringify(items.map(i=>({id:i.id,title:i.title}))));process.exit(0)}
if(a==='item get - --reveal --format json'){let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const ids=JSON.parse(s).map(x=>x.id);
for(const i of items.filter(i=>ids.includes(i.id)))process.stdout.write(JSON.stringify(i,null,2)+'\\n')});return}
process.exit(9)`,
    ),
  };
});
afterEach(async () => h.close());

const imports = async () =>
  (await admin.get('/api/v1/imports')).json().imports as { sourceType: string; via: string }[];

describe('hirz CLI end to end', () => {
  it('login with a device key, then import and sync from all three managers without sending plaintext', async () => {
    const code = await enrolmentCode(cs);
    expect(await run('login', '--server', ORIGIN, '--code-file', code.file), err.join('\n')).toBe(0);
    expect(out.join('\n')).toContain('without a passphrase');
    expect(statSync(env.HIRZ_DEVICE_FILE!).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(env.HIRZ_DEVICE_FILE!, 'utf8')).deviceKey).toBe(code.key);

    expect(await run('import', join(FIX, 'chromium.csv'), '--no-pwned'), err.join('\n')).toBe(0);
    expect(await run('import', join(FIX, 'generic.csv'), '--no-pwned')).toBe(1);
    expect(err.at(-1)).toContain('--map');
    expect(
      await run('import', join(FIX, 'generic.csv'), '--no-pwned', '--map', 'url=Web Address,password=Nope'),
    ).toBe(1);
    expect(err.at(-1)).toContain("don't match");
    expect(
      await run(
        'import',
        join(FIX, 'generic.csv'),
        '--no-pwned',
        '--map',
        'url=Web Address,password=Secret,username=Login',
      ),
      err.join('\n'),
    ).toBe(0);
    expect(out.join('\n')).toContain('Since the last import:');
    expect(await run('sync', 'bitwarden', '--no-pwned'), err.join('\n')).toBe(0);
    expect(
      await run(
        'sync',
        'keepassxc',
        '--database',
        join(dir, 'db.kdbx'),
        '--password-file',
        join(dir, 'kp'),
        '--no-pwned',
      ),
      err.join('\n'),
    ).toBe(0);
    expect(await run('sync', '1password', '--no-pwned'), err.join('\n')).toBe(0);
    expect((await imports()).map((i) => `${i.sourceType}:${i.via}`).sort()).toEqual([
      '1password:cli',
      'bitwarden:cli',
      'chromium:cli',
      'generic:cli',
      'keepassxc:cli',
    ]);
    expect(await run('score'), err.join('\n')).toBe(0);
    expect(out.join('\n')).toMatch(/Score: \d+ \/ 100/);

    // Zero knowledge: no password, username, passphrase or device key in any request or output.
    const everything = [...sent, ...out, ...err].join('\n');
    for (const secret of [...(await fixtureSecrets()), code.key])
      expect(everything, secret).not.toContain(secret);
  });

  it('dry run sends nothing; vendor problems exit 3 with a short, redacted message', async () => {
    await run('login', '--server', ORIGIN, '--code-file', (await enrolmentCode(cs)).file);
    sent.length = 0;
    expect(await run('sync', 'bitwarden', '--dry-run', '--no-pwned')).toBe(0);
    expect(sent.some((s) => s.startsWith('POST /api/v1/imports'))).toBe(false);
    expect(out.join('\n')).toContain('dry run');

    env.FAKE_BW_STATUS = 'locked';
    expect(await run('sync', 'bitwarden')).toBe(3);
    expect(err.at(-1)).toContain('bw unlock');
    expect(await run('sync', 'keepassxc', '--database', join(dir, 'db.kdbx'))).toBe(3);
    expect(err.at(-1)).toContain('Invalid credentials');
    expect(err.at(-1)).toContain('[redacted]');
    expect(await run('sync', 'keepassxc')).toBe(1);
    expect(await run('sync', 'lastpass')).toBe(1);
    env.HIRZ_OP_BIN = join(dir, 'missing-op');
    expect(await run('sync', '1password')).toBe(3);
  });

  it('without a device key the passphrase is needed; revoking the device locks the CLI out', async () => {
    expect(await run('login', '--server', ORIGIN, '--code-file', (await enrolmentCode(null)).file)).toBe(0);
    expect(out.join('\n')).toContain('No device key');
    expect(await run('import', join(FIX, 'chromium.csv'), '--no-pwned')).toBe(2);
    expect(err.at(-1)).toContain('--passphrase-file');
    expect(
      await run('import', join(FIX, 'chromium.csv'), '--no-pwned', '--passphrase-file', join(dir, 'pp')),
    ).toBe(0);
    writeFileSync(join(dir, 'bad'), 'wrong passphrase');
    expect(await run('import', join(FIX, 'chromium.csv'), '--passphrase-file', join(dir, 'bad'))).toBe(2);

    const { devices } = (await admin.get('/api/v1/cli/devices')).json() as { devices: { id: string }[] };
    await admin.req('DELETE', `/api/v1/cli/devices/${devices[0]!.id}`);
    expect(await run('score')).toBe(2);
    expect(err.at(-1)).toContain('revoked');
  });

  it('refuses bad codes and plain-HTTP servers; logout removes the device file', async () => {
    writeFileSync(join(dir, 'junk'), 'not-a-code');
    expect(await run('login', '--server', ORIGIN, '--code-file', join(dir, 'junk'))).toBe(1);
    const code = await enrolmentCode(cs);
    expect(await run('login', '--server', 'http://192.168.1.5:8080', '--code-file', code.file)).toBe(1);
    // A code is single-use.
    expect(await run('login', '--server', ORIGIN, '--code-file', code.file)).toBe(0);
    expect(await run('login', '--server', ORIGIN, '--code-file', code.file)).toBe(2);
    expect(await run('logout')).toBe(0);
    expect(await run('score')).toBe(2);
  });

  it('a household member’s CLI publishes the household key derived from the Client Secret', async () => {
    await admin.post('/api/v1/household', { name: 'Home' });
    await run('login', '--server', ORIGIN, '--code-file', (await enrolmentCode(cs)).file);
    expect(await run('import', join(FIX, 'chromium.csv'), '--no-pwned')).toBe(0);
    const hh = (await admin.get('/api/v1/household')).json().household;
    expect(hh.myBoxPublicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
