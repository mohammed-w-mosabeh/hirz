import { CryptoError, sodium } from './sodium.ts';
import { toHex, utf8 } from './encoding.ts';

const subtle = (): SubtleCrypto => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new CryptoError('WebCrypto unavailable (insecure context?)');
  return s;
};

const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;

export async function randomBytes(n: number): Promise<Uint8Array> {
  return (await sodium()).randombytes_buf(n);
}

/** Best-effort wipe of key material held in a Uint8Array. */
export async function zeroize(...bufs: (Uint8Array | undefined | null)[]): Promise<void> {
  const s = await sodium();
  for (const b of bufs) if (b && b.length) s.memzero(b);
}

export async function constantTimeEqual(a: Uint8Array, b: Uint8Array): Promise<boolean> {
  if (a.length !== b.length) return false;
  return (await sodium()).memcmp(a, b);
}

/** HKDF-SHA256 (RFC 5869). */
export async function hkdf(
  ikm: Uint8Array,
  info: string | Uint8Array,
  length = 32,
  salt: Uint8Array = new Uint8Array(0),
): Promise<Uint8Array> {
  const key = await subtle().importKey('raw', buf(ikm), 'HKDF', false, ['deriveBits']);
  const bits = await subtle().deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: buf(salt),
      info: buf(typeof info === 'string' ? utf8(info) : info),
    },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

/** HMAC-SHA256 with an arbitrary-length key. */
export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await subtle().importKey('raw', buf(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', k, buf(data)));
}

export async function sha256(data: Uint8Array | string): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest('SHA-256', buf(typeof data === 'string' ? utf8(data) : data)));
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  return toHex(await sha256(data));
}
