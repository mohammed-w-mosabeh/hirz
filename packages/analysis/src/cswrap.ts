import {
  clientSecretFromPassphrase,
  CS_ARGON2,
  CS_BYTES,
  CryptoError,
  fromBase64Url,
  hkdf,
  sha256,
  toBase64Url,
  utf8,
} from '@hirz/crypto';

/**
 * Client Secret wrapping (ADR 0012). AES-256-GCM via WebCrypto; the wrapping key comes from a passkey's
 * PRF output or from the analysis passphrase (Argon2id). All of this runs client-side only.
 */
export type WrapKind = 'prf' | 'passphrase' | 'device';

/** PRF eval input (ADR 0004): SHA-256("hirz-cs-v1"). */
export const prfSalt = (): Promise<Uint8Array> => sha256('hirz-cs-v1');

export const prfWrappingKey = (prfOutput: Uint8Array): Promise<Uint8Array> => {
  if (prfOutput.length !== 32) throw new CryptoError('PRF output must be 32 bytes');
  return hkdf(prfOutput, 'hirz-cs-wrap-v1');
};

/** CLI device key (ADR 0020): 32 random bytes held only in the CLI's key file. */
export const deviceWrappingKey = (deviceKey: Uint8Array): Promise<Uint8Array> => {
  if (deviceKey.length !== 32) throw new CryptoError('device key must be 32 bytes');
  return hkdf(deviceKey, 'hirz-cs-device-v1');
};

/** Argon2id(passphrase, salt) with the ADR 0004 parameters. Slow by design (~64 MiB). */
export const passphraseWrappingKey = (passphrase: string, salt: Uint8Array): Promise<Uint8Array> =>
  clientSecretFromPassphrase(passphrase, salt);

export const newSalt = (): Uint8Array =>
  globalThis.crypto.getRandomValues(new Uint8Array(CS_ARGON2.saltBytes));
export const newClientSecret = (): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(CS_BYTES));

const aad = (userId: string, kind: WrapKind) => utf8(`hirz-cs-v1|${userId}|${kind}`);
const ab = (b: Uint8Array) => b.slice().buffer as ArrayBuffer;

async function aesKey(raw: Uint8Array, usage: ('encrypt' | 'decrypt')[]) {
  if (raw.length !== 32) throw new CryptoError('wrapping key must be 32 bytes');
  return globalThis.crypto.subtle.importKey('raw', ab(raw), 'AES-GCM', false, usage);
}

/** → base64url(IV(12) || ciphertext(32) || tag(16)), 80 chars. */
export async function wrapClientSecret(
  key: Uint8Array,
  cs: Uint8Array,
  userId: string,
  kind: WrapKind,
): Promise<string> {
  if (cs.length !== CS_BYTES) throw new CryptoError('invalid client secret');
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: ab(aad(userId, kind)) },
      await aesKey(key, ['encrypt']),
      ab(cs),
    ),
  );
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toBase64Url(out);
}

/** Throws CryptoError('wrong_secret') when the key (passkey / passphrase) doesn't match. */
export async function unwrapClientSecret(
  key: Uint8Array,
  wrapped: string,
  userId: string,
  kind: WrapKind,
): Promise<Uint8Array> {
  const blob = fromBase64Url(wrapped);
  if (blob.length !== 60) throw new CryptoError('invalid wrap');
  try {
    const pt = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ab(blob.subarray(0, 12)), additionalData: ab(aad(userId, kind)) },
      await aesKey(key, ['decrypt']),
      ab(blob.subarray(12)),
    );
    return new Uint8Array(pt);
  } catch {
    throw new CryptoError('wrong_secret');
  }
}
