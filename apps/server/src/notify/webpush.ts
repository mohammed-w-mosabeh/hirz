import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto';
import { decrypt, encrypt } from '@hirz/crypto';
import type { MetaRepo } from '../repos/meta.ts';

/**
 * Web Push (ADR 0048) with node:crypto only: VAPID (RFC 8292) authenticates the server to the push
 * service, aes128gcm (RFC 8291) encrypts the payload to the browser's key, so the push service relays
 * ciphertext it can't read.
 */

export const META_VAPID = 'webpush.vapid';
const vapidAad = { table: 'app_meta', column: 'value', rowId: META_VAPID };
const RECORD_SIZE = 4096;
/** Room for the payload inside one record (header 86 + padding delimiter 1 + tag 16). */
export const MAX_PAYLOAD = RECORD_SIZE - 86 - 17;

const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const fromB64u = (s: string) => Buffer.from(s.replace(/=+$/, ''), 'base64url');

export interface Vapid {
  privateKey: KeyObject;
  /** Uncompressed point, base64url: the browser's `applicationServerKey`. */
  publicKey: string;
}

function rawPublic(key: KeyObject): Buffer {
  const jwk = key.export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), fromB64u(jwk.x!), fromB64u(jwk.y!)]);
}

/** The instance's VAPID key pair, created on first use and stored encrypted under the settings key. */
export async function loadVapid(meta: MetaRepo, settingsKey: Uint8Array): Promise<Vapid> {
  const stored = await meta.get(META_VAPID);
  let pem: string;
  if (stored) {
    pem = new TextDecoder().decode(await decrypt(settingsKey, Buffer.from(stored, 'base64'), vapidAad));
  } else {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    await meta.set(META_VAPID, Buffer.from(await encrypt(settingsKey, pem, vapidAad)).toString('base64'));
  }
  const privateKey = createPrivateKey(pem);
  return { privateKey, publicKey: b64u(rawPublic(createPublicKey(privateKey))) };
}

/** `Authorization: vapid t=…, k=…` for one push service origin (RFC 8292). */
export function vapidHeader(v: Vapid, endpoint: string, subject: string, now: number): string {
  const enc = (o: object) => b64u(Buffer.from(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: subject,
  })}`;
  const sig = sign('sha256', Buffer.from(unsigned), { key: v.privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${v.publicKey}`;
}

/** Encrypt `payload` to a subscription (RFC 8291, one aes128gcm record). */
export function encryptPayload(
  payload: Buffer,
  keys: { p256dh: string; auth: string },
  rand: { salt?: Buffer; ecdh?: ReturnType<typeof createECDH> } = {},
): Buffer {
  if (payload.length > MAX_PAYLOAD) throw new Error('payload too large');
  const uaPublic = fromB64u(keys.p256dh);
  const authSecret = fromB64u(keys.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16) throw new Error('bad keys');
  const ecdh = rand.ecdh ?? createECDH('prime256v1');
  if (!rand.ecdh) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = rand.salt ?? randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  return aes128gcm(ikm, salt, asPublic, payload);
}

/**
 * One-record `aes128gcm` content coding (RFC 8188 §2): derive CEK and nonce from `ikm` and `salt`,
 * append the last-record delimiter (0x02), seal, and prefix the header (salt ‖ rs ‖ idlen ‖ keyid).
 */
export function aes128gcm(ikm: Buffer, salt: Buffer, keyid: Buffer, plaintext: Buffer): Buffer {
  if (salt.length !== 16 || keyid.length > 255) throw new Error('bad header');
  // One record holds the plaintext, its delimiter and the tag (rs counts those, not the header).
  if (plaintext.length + 17 > RECORD_SIZE) throw new Error('payload too large');
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, rs, Buffer.from([keyid.length]), keyid, body]);
}

/** The notification the service worker shows: title, text and where a tap leads. */
export function pushPayload(msg: { title: string; message: string; url: string }): Buffer {
  let message = msg.message;
  for (;;) {
    const b = Buffer.from(JSON.stringify({ title: msg.title, body: message, url: msg.url }));
    if (b.length <= MAX_PAYLOAD || message.length <= 1) return b;
    message = message.length > 201 ? `${message.slice(0, message.length - 201)}…` : '';
  }
}
