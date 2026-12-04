import { readFile } from 'node:fs/promises';
import { parseExport, parseMappingArg, ImportError, type SourceType } from '@hirz/importers';
import { unwrapClientSecret, deviceWrappingKey } from '@hirz/analysis';
import { fromBase64Url } from '@hirz/crypto';
import {
  DIFF_FLAGS,
  type CliEnrolled,
  type CliMe,
  type Domain,
  type DomainList,
  type ImportDiff,
  type Score,
} from '@hirz/shared';
import { Api } from './api.ts';
import { checkServerUrl, deleteDevice, devicePath, loadDevice, saveDevice, type Device } from './config.ts';
import type { Deps } from './deps.ts';
import { CliError, EXIT } from './errors.ts';
import { analyseAndPush, type PushResult } from './push.ts';
import { unlock } from './unlock.ts';
import { syncVendor, type Vendor, type VendorOpts } from './vendors.ts';

export interface Flags {
  server?: string;
  name?: string;
  'code-file'?: string;
  'allow-http'?: boolean;
  source?: string;
  'no-pwned'?: boolean;
  'dry-run'?: boolean;
  'passphrase-file'?: string;
  database?: string;
  'key-file'?: string;
  'no-password'?: boolean;
  'password-file'?: string;
  json?: boolean;
  map?: string;
}

const CODE_RE = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;

export async function login(deps: Deps, f: Flags): Promise<void> {
  if (!f.server)
    throw new CliError('usage', EXIT.usage, 'Usage: hirz login --server <url> [--code-file <file>]');
  const server = checkServerUrl(f.server, !!f['allow-http']);
  if (server.startsWith('http:'))
    deps.err('Warning: plain HTTP — the device token travels unencrypted on your network.');
  const raw = f['code-file']
    ? (await readFile(f['code-file'], 'utf8')).trim()
    : deps.isTTY
      ? (await deps.prompt('Enrolment code (Settings → Command line): ', true)).trim()
      : '';
  const m = CODE_RE.exec(raw);
  if (!m) throw new CliError('bad_code', EXIT.usage, 'That is not a Hirz enrolment code.');
  // Only the token half goes to the server; the device key stays on this computer (ADR 0020).
  const enrolled = await new Api(server, null, deps.fetch).json<CliEnrolled>('POST', '/cli/enroll', {
    enrollToken: m[1],
  });
  const device: Device = {
    server,
    deviceId: enrolled.deviceId,
    userId: enrolled.userId,
    token: enrolled.token,
    deviceKey: m[2]!,
  };
  const api = new Api(server, device.token, deps.fetch);
  const me = await api.json<CliMe>('GET', '/cli/me');
  const wrap = me.wraps.find((w) => w.kind === 'device');
  let keyOk = false;
  if (wrap) {
    try {
      (
        await unwrapClientSecret(
          await deviceWrappingKey(fromBase64Url(device.deviceKey)),
          wrap.wrapped,
          me.userId,
          'device',
        )
      ).fill(0);
      keyOk = true;
    } catch {
      throw new CliError(
        'device_key_stale',
        EXIT.auth,
        "The code's device key doesn't match. Create a new code in the web app.",
      );
    }
  }
  await saveDevice(devicePath(deps.env), device);
  deps.out(`Enrolled as ${me.handle} on ${server}.`);
  deps.out(
    keyOk
      ? 'This device can sync without a passphrase.'
      : 'No device key: you will be asked for your analysis passphrase.',
  );
}

export async function logout(deps: Deps): Promise<void> {
  const removed = await deleteDevice(devicePath(deps.env));
  deps.out(removed ? 'Removed this device’s file.' : 'This computer was not enrolled.');
  deps.out('Revoke the device in the web app (Settings → Command line) to invalidate its token.');
}

async function session(deps: Deps) {
  const device = await loadDevice(devicePath(deps.env));
  return { device, api: new Api(device.server, device.token, deps.fetch) };
}

function report(deps: Deps, f: Flags, r: PushResult): void {
  if (f.json) return deps.out(JSON.stringify(r));
  deps.out(
    `${f['dry-run'] ? 'Analysed (dry run, nothing sent)' : 'Imported'}: ${r.entries} entries, ${r.skipped} skipped.`,
  );
  deps.out(r.pwnedChecked ? 'Breached-password check: done.' : 'Breached-password check: skipped.');
  if (r.householdTags) deps.out('Household reuse check: included.');
  if (r.diff) for (const line of diffLines(r.diff)) deps.out(line);
}

/** Re-import diff (ADR 0021), compared with the merged vault before this import. */
export function diffLines(d: ImportDiff): string[] {
  const flags = (f: ImportDiff['fixed']) =>
    DIFF_FLAGS.filter((k) => f[k] > 0)
      .map((k) => `${k === 'insecure' ? 'not HTTPS' : k} ${f[k]}`)
      .join(', ');
  const fixed = flags(d.fixed);
  const regressed = flags(d.regressed);
  return [
    `Since the last import: ${d.added} new, ${d.removed} gone, ${d.changed} passwords changed.`,
    `  Fixed: ${fixed || 'none'}.`,
    `  New problems: ${regressed || 'none'}.`,
  ];
}

export async function importFile(deps: Deps, file: string | undefined, f: Flags): Promise<void> {
  if (!file)
    throw new CliError('usage', EXIT.usage, 'Usage: hirz import <file> [--source <type>] [--map <mapping>]');
  if (f.map && f.source && f.source !== 'generic')
    throw new CliError('usage', EXIT.usage, '--map only works with --source generic (or no --source).');
  let mapping: Record<string, string> | undefined;
  try {
    mapping = f.map ? parseMappingArg(f.map) : undefined;
  } catch {
    throw new CliError(
      'usage',
      EXIT.usage,
      'Use --map url=<column>,password=<column>[,username=…,name=…,totp=…,modified=…].',
    );
  }
  const source = (mapping ? 'generic' : f.source) as SourceType | undefined;
  const { device, api } = await session(deps);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(file));
  } catch {
    throw new CliError('file', EXIT.usage, `Can't read ${file}.`);
  }
  let parsed;
  try {
    parsed = await parseExport(bytes, source, mapping);
  } catch (e) {
    const code = e instanceof ImportError ? e.code : null;
    throw new CliError(
      'parse',
      EXIT.usage,
      code === 'invalid_mapping'
        ? "The --map columns don't match this file's header (url and password are required)."
        : code === 'unknown_format' && /\.csv$/i.test(file)
          ? "Can't recognise this CSV. Map its columns with --map url=<column>,password=<column>,…"
          : code
            ? `Can't import this file (${code}).`
            : "Can't import this file.",
    );
  } finally {
    bytes.fill(0);
  }
  const keys = await unlock(api, device, deps, { passphraseFile: f['passphrase-file'] });
  try {
    report(
      deps,
      f,
      await analyseAndPush(api, keys, parsed, { pwned: !f['no-pwned'], dryRun: !!f['dry-run'] }),
    );
  } finally {
    keys.cs.fill(0);
    keys.hrk?.fill(0);
  }
}

export async function sync(deps: Deps, vendor: string | undefined, f: Flags): Promise<void> {
  if (vendor !== 'bitwarden' && vendor !== 'keepassxc' && vendor !== '1password')
    throw new CliError('usage', EXIT.usage, 'Usage: hirz sync bitwarden|keepassxc|1password');
  const { device, api } = await session(deps);
  // Unlock first: no point exporting the vault if the analysis key can't be opened.
  const keys = await unlock(api, device, deps, { passphraseFile: f['passphrase-file'] });
  try {
    const o: VendorOpts = {
      env: deps.env,
      database: f.database,
      keyFile: f['key-file'],
      noPassword: f['no-password'],
      passwordFile: f['password-file'],
    };
    const parsed = await syncVendor(vendor as Vendor, o);
    report(
      deps,
      f,
      await analyseAndPush(api, keys, parsed, { pwned: !f['no-pwned'], dryRun: !!f['dry-run'] }),
    );
  } finally {
    keys.cs.fill(0);
    keys.hrk?.fill(0);
  }
}

export async function score(deps: Deps, f: Flags): Promise<void> {
  const { api } = await session(deps);
  const s = await api.json<Score>('GET', '/score');
  if (f.json) return deps.out(JSON.stringify(s));
  deps.out(
    s.total === null
      ? 'No score yet.'
      : `Score: ${Math.round(s.total)} / 100 (coverage ${Math.round(s.coverage)}%)`,
  );
  for (const p of s.pillars)
    if (p.score !== null) deps.out(`  ${p.pillar.padEnd(10)} ${Math.round(p.score)}`);
}

/** One domain's checks as plain lines (pure; tests). */
export function domainLines(d: Domain): string[] {
  const c = d.checks;
  if (!c) return [`${d.name}: not checked yet.`];
  const yn = (v: boolean | null | undefined) =>
    v === null || v === undefined ? 'unknown' : v ? 'yes' : 'no';
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const out = [`${d.name} — checked ${new Date(c.at).toISOString().replace('T', ' ').slice(0, 16)} UTC`];
  if (!c.resolves) out.push('  Not delegated: no NS records.');
  out.push(`  SPF        ${c.spf.status}`);
  out.push(`  DMARC      ${c.dmarc.status}`);
  out.push(`  DKIM       ${c.dkim.found.length ? `found: ${c.dkim.found.join(', ')}` : 'none found'}`);
  out.push(`  MTA-STS ${yn(c.mtaSts)} · TLS-RPT ${yn(c.tlsRpt)} · CAA ${yn(c.caa)} · DNSSEC ${yn(c.dnssec)}`);
  out.push(`  Dangling   ${c.dangling.length ? c.dangling.join(', ') : 'none'}`);
  const w = c.web;
  if (w?.rdap)
    out.push(
      `  Expires    ${w.rdap.expiresAt ? day(w.rdap.expiresAt) : 'unknown'} · transfer lock ${yn(w.rdap.transferLock)}`,
    );
  for (const t of w?.tls ?? [])
    out.push(
      `  TLS        ${t.host}: ${t.valid ? `valid until ${t.validTo ? day(t.validTo) : '?'}${t.protocol ? ` (${t.protocol})` : ''}` : `invalid (${t.error ?? 'error'})`}`,
    );
  if (w) out.push(`  HSTS ${yn(w.hsts)} · security.txt ${yn(w.securityTxt)}`);
  if (c.errors.length) out.push(`  Lookups that failed (unknown, not failed): ${c.errors.join(', ')}`);
  return out;
}

/** `hirz scan domain <name>`: add it if needed, check it now, print the result (ADR 0020 amendment). */
export async function scan(
  deps: Deps,
  what: string | undefined,
  name: string | undefined,
  f: Flags,
): Promise<void> {
  if (what !== 'domain' || !name)
    throw new CliError('usage', EXIT.usage, 'Usage: hirz scan domain <name> [--json]');
  const wanted = name.trim().toLowerCase().replace(/\.$/, '');
  const { api } = await session(deps);
  let list = await api.json<DomainList>('GET', '/domains');
  if (!list.checksEnabled)
    throw new CliError(
      'provider_disabled',
      EXIT.server,
      'Domain checks are turned off on this server (Privacy page, "Domain checks").',
    );
  let d = list.domains.find((x) => x.name === wanted);
  if (!d) {
    list = await api.json<DomainList>('POST', '/domains', { name: wanted });
    d = list.domains.find((x) => x.name === wanted);
    if (!d) throw new CliError('internal', EXIT.server, 'The server did not add the domain.');
  }
  list = await api.json<DomainList>('POST', `/domains/${encodeURIComponent(d.id)}/check`);
  d = list.domains.find((x) => x.id === d!.id) ?? d;
  if (f.json) return deps.out(JSON.stringify(d));
  for (const line of domainLines(d)) deps.out(line);
}
