import { readFile } from 'node:fs/promises';
import { deviceWrappingKey, passphraseWrappingKey, unwrapClientSecret } from '@hirz/analysis';
import { fromBase64Url, householdBoxKeyPair, openHrk, toBase64Url } from '@hirz/crypto';
import type { CliMe } from '@hirz/shared';
import type { Api } from './api.ts';
import type { Device } from './config.ts';
import type { Deps } from './deps.ts';
import { CliError, EXIT } from './errors.ts';

export interface Unlocked {
  cs: Uint8Array;
  /** Household Reuse Key when this member holds it (ADR 0019). */
  hrk?: Uint8Array;
}

async function passphrase(deps: Deps, file?: string): Promise<string> {
  const path = file ?? deps.env.HIRZ_ANALYSIS_PASSPHRASE_FILE;
  if (path) return (await readFile(path, 'utf8')).replace(/\r?\n$/, '');
  if (!deps.isTTY)
    throw new CliError(
      'passphrase_required',
      EXIT.auth,
      'No device key for this computer and no passphrase given. Use --passphrase-file or re-enrol with your vault unlocked.',
    );
  return deps.prompt('Analysis passphrase: ', true);
}

/** Unwrap the Client Secret with the device key, else the analysis passphrase (ADR 0020). */
export async function unlock(
  api: Api,
  device: Device,
  deps: Deps,
  opts: { passphraseFile?: string } = {},
): Promise<Unlocked> {
  const me = await api.json<CliMe>('GET', '/cli/me');
  if (me.wraps.length === 0)
    throw new CliError(
      'no_client_secret',
      EXIT.auth,
      'Set up vault analysis in the web app first (Passwords page).',
    );
  const deviceWrap = me.wraps.find((w) => w.kind === 'device');
  const passWrap = me.wraps.find((w) => w.kind === 'passphrase');
  let cs: Uint8Array;
  if (deviceWrap && device.deviceKey && !opts.passphraseFile) {
    try {
      const key = await deviceWrappingKey(fromBase64Url(device.deviceKey));
      cs = await unwrapClientSecret(key, deviceWrap.wrapped, me.userId, 'device');
    } catch {
      throw new CliError(
        'device_key_stale',
        EXIT.auth,
        'This device key no longer unlocks your analysis key. Enrol the device again.',
      );
    }
  } else if (passWrap?.salt) {
    const pp = await passphrase(deps, opts.passphraseFile);
    try {
      cs = await unwrapClientSecret(
        await passphraseWrappingKey(pp, fromBase64Url(passWrap.salt)),
        passWrap.wrapped,
        me.userId,
        'passphrase',
      );
    } catch {
      throw new CliError('wrong_passphrase', EXIT.auth, "That passphrase doesn't unlock your analysis key.");
    }
  } else {
    throw new CliError(
      'no_cli_unlock',
      EXIT.auth,
      'Your analysis key is only unlocked by passkeys. Add a passphrase in the web app, or re-enrol with your vault unlocked.',
    );
  }
  return { cs, hrk: await household(api, me, cs) };
}

/** Publish this member's household box key and open the HRK if it was sealed to it (ADR 0019). */
async function household(api: Api, me: CliMe, cs: Uint8Array): Promise<Uint8Array | undefined> {
  if (!me.household) return undefined;
  const kp = await householdBoxKeyPair(cs);
  try {
    const pk = toBase64Url(kp.publicKey);
    if (me.household.myBoxPublicKey !== pk) {
      await api.json('PUT', '/household/me/box-key', { publicKey: pk });
      return undefined; // a new key can't open the old wrap; an admin re-seals on their next unlock
    }
    if (!me.household.mySealedHrk) return undefined;
    try {
      return await openHrk(me.household.mySealedHrk, kp);
    } catch {
      return undefined;
    }
  } finally {
    kp.secretKey.fill(0);
  }
}
