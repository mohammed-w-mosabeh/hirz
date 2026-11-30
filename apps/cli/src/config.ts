import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { CliError, EXIT } from './errors.ts';

/** Saved after `hirz login` (ADR 0020). The device key and token make this file a secret: mode 0600. */
export interface Device {
  server: string;
  deviceId: string;
  userId: string;
  token: string;
  /** base64url 32 bytes; unwraps this device's Client Secret wrap. */
  deviceKey: string;
}

export function devicePath(env: NodeJS.ProcessEnv): string {
  if (env.HIRZ_DEVICE_FILE) return env.HIRZ_DEVICE_FILE;
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config');
  return join(base, 'hirz', 'device.json');
}

export async function saveDevice(path: string, d: Device): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(d, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600); // writeFile's mode only applies to new files
}

export async function loadDevice(path: string): Promise<Device> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    throw new CliError(
      'not_enrolled',
      EXIT.auth,
      'This computer is not enrolled. Run `hirz login --server <url>` first.',
    );
  }
  const d = JSON.parse(raw) as Partial<Device>;
  if (!d.server || !d.token || !d.deviceId || !d.userId || d.deviceKey === undefined)
    throw new CliError(
      'device_file_invalid',
      EXIT.auth,
      `The device file ${path} is incomplete. Run \`hirz login\` again.`,
    );
  return d as Device;
}

export async function deleteDevice(path: string): Promise<boolean> {
  try {
    await rm(path);
    return true;
  } catch {
    return false;
  }
}

/** HTTPS, or plain HTTP only to loopback unless explicitly allowed (the token would travel in clear). */
export function checkServerUrl(raw: string, allowHttp: boolean): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new CliError('bad_server_url', EXIT.usage, `Not a URL: ${raw}`);
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (loopback || allowHttp)))
    throw new CliError(
      'insecure_server_url',
      EXIT.usage,
      'Use an https:// address. For a plain-HTTP server on your own network, add --allow-http.',
    );
  return u.origin;
}
