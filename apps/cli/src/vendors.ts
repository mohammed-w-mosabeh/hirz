import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { parseExport, type VaultItem } from '@hirz/importers';
import { CliError, EXIT, firstLine } from './errors.ts';
import { mapOpItems, parseJsonStream } from './onepassword.ts';

export type Vendor = 'bitwarden' | 'keepassxc' | '1password';
export interface Parsed {
  source: 'bitwarden' | 'keepassxc' | '1password';
  items: VaultItem[];
  skipped: number;
}
const MAX_OUTPUT = 50 * 1024 * 1024;

/** Run a vendor CLI: argument array (no shell), output kept in memory, never written to disk. */
export function run(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  stdin?: Uint8Array | string,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    } catch {
      return reject(new CliError('vendor_missing', EXIT.vendor, `Couldn't start ${bin}.`));
    }
    const out: Buffer[] = [];
    let size = 0;
    let err = '';
    child.stdout.on('data', (b: Buffer) => {
      size += b.length;
      if (size > MAX_OUTPUT) child.kill();
      else out.push(b);
    });
    child.stderr.on('data', (b: Buffer) => (err += b.toString('utf8').slice(0, 4096)));
    child.on('error', () =>
      reject(new CliError('vendor_missing', EXIT.vendor, `${bin} is not installed or not on PATH.`)),
    );
    child.on('close', (code) => {
      const buf = Buffer.concat(out);
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
      if (code === 0) return resolve(bytes);
      buf.fill(0);
      reject(
        new CliError('vendor_failed', EXIT.vendor, `${bin} failed: ${firstLine(err) || `exit ${code}`}`),
      );
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(stdin ?? '');
  });
}

export interface VendorOpts {
  env: NodeJS.ProcessEnv;
  database?: string;
  keyFile?: string;
  noPassword?: boolean;
  passwordFile?: string;
}

async function bitwarden(o: VendorOpts): Promise<Parsed> {
  const bw = o.env.HIRZ_BW_BIN || 'bw';
  const status = JSON.parse(new TextDecoder().decode(await run(bw, ['status'], o.env))) as {
    status?: string;
  };
  if (status.status !== 'unlocked')
    throw new CliError(
      'vendor_locked',
      EXIT.vendor,
      `Bitwarden is ${status.status ?? 'not ready'}. Run \`bw unlock\` and export BW_SESSION (or use \`bw unlock --passwordenv\`).`,
    );
  const bytes = await run(bw, ['export', '--format', 'json', '--raw'], o.env);
  if (bytes.length === 0) throw new CliError('vendor_empty', EXIT.vendor, 'bw printed no export.');
  try {
    return (await parseExport(bytes, 'bitwarden')) as Parsed;
  } finally {
    bytes.fill(0);
  }
}

async function keepassxc(o: VendorOpts): Promise<Parsed> {
  if (!o.database) throw new CliError('usage', EXIT.usage, 'keepassxc needs --database <file.kdbx>.');
  const passwordFile = o.passwordFile ?? o.env.HIRZ_KEEPASSXC_PASSWORD_FILE;
  // The database password goes to the child's stdin (observed behaviour; the man page doesn't document it).
  const password =
    passwordFile && !o.noPassword
      ? `${(await readFile(passwordFile, 'utf8')).replace(/\r?\n$/, '')}\n`
      : undefined;
  const args = [
    'export',
    '-q',
    '-f',
    'csv',
    ...(o.keyFile ? ['-k', o.keyFile] : []),
    ...(o.noPassword ? ['--no-password'] : []),
    o.database,
  ];
  const bytes = await run(o.env.HIRZ_KEEPASSXC_BIN || 'keepassxc-cli', args, o.env, password);
  try {
    return (await parseExport(bytes, 'keepassxc')) as Parsed;
  } finally {
    bytes.fill(0);
  }
}

async function onepassword(o: VendorOpts): Promise<Parsed> {
  const op = o.env.HIRZ_OP_BIN || 'op';
  const list = await run(op, ['item', 'list', '--categories', 'Login', '--format', 'json'], o.env);
  const full = await run(op, ['item', 'get', '-', '--reveal', '--format', 'json'], o.env, list);
  try {
    return { source: '1password', ...mapOpItems(parseJsonStream(new TextDecoder().decode(full))) };
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError('vendor_output', EXIT.vendor, "Couldn't read op's output.");
  } finally {
    full.fill(0);
  }
}

export function syncVendor(vendor: Vendor, o: VendorOpts): Promise<Parsed> {
  return vendor === 'bitwarden' ? bitwarden(o) : vendor === 'keepassxc' ? keepassxc(o) : onepassword(o);
}
