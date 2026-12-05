import { describe, expect, it } from 'vitest';
import {
  aadBytes,
  blindIndex,
  clientSecretFromPassphrase,
  clientSecretFromPrf,
  constantTimeEqual,
  CryptoError,
  decrypt,
  decryptString,
  deriveServerKeys,
  encrypt,
  fromBase64Any,
  fromBase64Url,
  fromHex,
  generateKey,
  hashPassword,
  hkdf,
  hmacSha256,
  makeKeyCheck,
  personalReuseKey,
  randomBytes,
  reuseTag,
  sha256Hex,
  toBase64Url,
  toHex,
  unwrapKey,
  utf8,
  verifyKeyCheck,
  verifyPassword,
  wrapKey,
  zeroize,
} from './index.ts';

const ctx = { table: 'identities', column: 'value_enc', rowId: 'id_1' };

describe('encoding', () => {
  it('round-trips base64url and hex', async () => {
    const b = await randomBytes(33);
    expect(fromBase64Url(toBase64Url(b))).toEqual(b);
    expect(fromHex(toHex(b))).toEqual(b);
    expect(fromBase64Any(Buffer.from(b).toString('base64'))).toEqual(b);
    expect(() => fromBase64Url('a+b')).toThrow();
    expect(() => fromHex('abc')).toThrow();
  });

  it('strips base64 padding in linear time (CodeQL js/polynomial-redos)', () => {
    expect(fromBase64Any('AAE=')).toEqual(new Uint8Array([0, 1]));
    const t = performance.now();
    expect(() => fromBase64Any(`${'='.repeat(200_000)}x`)).toThrow();
    expect(performance.now() - t).toBeLessThan(500);
  });
});

describe('known-answer vectors', () => {
  it('HKDF-SHA256 matches RFC 5869 test case 1', async () => {
    const okm = await hkdf(
      fromHex('0b'.repeat(22)),
      fromHex('f0f1f2f3f4f5f6f7f8f9'),
      42,
      fromHex('000102030405060708090a0b0c'),
    );
    expect(toHex(okm)).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    );
  });
  it('HMAC-SHA256 matches RFC 4231 test case 2', async () => {
    const mac = await hmacSha256(utf8('Jefe'), utf8('what do ya want for nothing?'));
    expect(toHex(mac)).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  });
  it('SHA-256 of "abc"', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('AEAD (XChaCha20-Poly1305)', () => {
  it('round-trips and uses fresh nonces', async () => {
    const key = await generateKey();
    const a = await encrypt(key, 'alice@example.com', ctx);
    const b = await encrypt(key, 'alice@example.com', ctx);
    expect(toHex(a)).not.toBe(toHex(b));
    expect(await decryptString(key, a, ctx)).toBe('alice@example.com');
  });

  it('fails on tamper, wrong key, or wrong AAD (row swap)', async () => {
    const key = await generateKey();
    const blob = await encrypt(key, 'secret', ctx);
    const tampered = blob.slice();
    tampered[tampered.length - 1]! ^= 1;
    await expect(decrypt(key, tampered, ctx)).rejects.toThrow(CryptoError);
    await expect(decrypt(await generateKey(), blob, ctx)).rejects.toThrow('decryption failed');
    await expect(decrypt(key, blob, { ...ctx, rowId: 'id_2' })).rejects.toThrow('decryption failed');
    await expect(decrypt(key, blob.subarray(0, 10), ctx)).rejects.toThrow('unsupported ciphertext');
  });

  it('rejects bad keys and AAD separators', async () => {
    await expect(encrypt(new Uint8Array(16), 'x', ctx)).rejects.toThrow('invalid key length');
    expect(() => aadBytes({ table: 'a|b', column: 'c', rowId: 'd' })).toThrow();
  });

  it('error messages never contain plaintext or key material', async () => {
    const key = await generateKey();
    const blob = await encrypt(key, 'PLAINTEXT_MARKER', ctx);
    try {
      await decrypt(await generateKey(), blob, ctx);
    } catch (e) {
      const msg = String(e) + JSON.stringify(e);
      expect(msg).not.toContain('PLAINTEXT_MARKER');
      expect(msg).not.toContain(toHex(key));
      expect(msg).not.toContain(toBase64Url(key));
    }
  });
});

describe('envelope encryption', () => {
  it('derives distinct, deterministic sub-keys from the master key', async () => {
    const mk = await randomBytes(32);
    const k1 = await deriveServerKeys(mk);
    const k2 = await deriveServerKeys(mk);
    expect(k1.kek).toEqual(k2.kek);
    expect(toHex(k1.kek)).not.toBe(toHex(k1.bidx));
    expect(new Set([k1.kek, k1.bidx, k1.settings].map(toHex)).size).toBe(3);
    expect(k1.settings).toEqual(k2.settings);
    await expect(deriveServerKeys(new Uint8Array(31))).rejects.toThrow();
  });

  it('wraps/unwraps a DEK bound to its owner', async () => {
    const { kek } = await deriveServerKeys(await randomBytes(32));
    const dek = await generateKey();
    const wrapped = await wrapKey(kek, dek, { table: 'users', rowId: 'u1' });
    expect(await unwrapKey(kek, wrapped, { table: 'users', rowId: 'u1' })).toEqual(dek);
    await expect(unwrapKey(kek, wrapped, { table: 'users', rowId: 'u2' })).rejects.toThrow();
    await expect(wrapKey(kek, new Uint8Array(5), { table: 'users', rowId: 'u1' })).rejects.toThrow();
  });

  it('key check detects a wrong master key', async () => {
    const a = await deriveServerKeys(await randomBytes(32));
    const b = await deriveServerKeys(await randomBytes(32));
    const kcv = await makeKeyCheck(a.kek);
    expect(await verifyKeyCheck(a.kek, kcv)).toBe(true);
    expect(await verifyKeyCheck(b.kek, kcv)).toBe(false);
  });
});

describe('blind index', () => {
  it('is deterministic, normalized and purpose-separated', async () => {
    const key = await randomBytes(32);
    const a = await blindIndex(key, 'identity.email', 'Alice@Example.com ');
    expect(a).toBe(await blindIndex(key, 'identity.email', 'alice@example.com'));
    expect(a).not.toBe(await blindIndex(key, 'account.username', 'alice@example.com'));
    expect(a).not.toBe(await blindIndex(await randomBytes(32), 'identity.email', 'alice@example.com'));
    expect(a).not.toContain('alice');
  });
});

describe('client secret', () => {
  it('accepts 32-byte PRF output only', async () => {
    const prf = await randomBytes(32);
    const cs = clientSecretFromPrf(prf);
    expect(cs).toEqual(prf);
    expect(cs).not.toBe(prf);
    expect(() => clientSecretFromPrf(new Uint8Array(16))).toThrow();
  });

  it('derives deterministically from passphrase + salt (Argon2id)', async () => {
    const salt = await randomBytes(16);
    const a = await clientSecretFromPassphrase('correct horse battery staple', salt);
    const b = await clientSecretFromPassphrase('correct horse battery staple', salt);
    const c = await clientSecretFromPassphrase('correct horse battery staple', await randomBytes(16));
    expect(a).toHaveLength(32);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    await expect(clientSecretFromPassphrase('x', new Uint8Array(8))).rejects.toThrow();
    await expect(clientSecretFromPassphrase('', salt)).rejects.toThrow();
  }, 20_000);

  it('derives a reuse key and 96-bit reuse tags', async () => {
    const cs = await randomBytes(32);
    const rk = await personalReuseKey(cs);
    expect(rk).toHaveLength(32);
    const t = await reuseTag(rk, 'hunter2');
    expect(fromBase64Url(t)).toHaveLength(12);
    expect(t).toBe(await reuseTag(rk, 'hunter2'));
    expect(t).not.toBe(await reuseTag(rk, 'hunter3'));
    await expect(personalReuseKey(new Uint8Array(3))).rejects.toThrow();
  });
});

describe('password hashing', () => {
  it('verifies correct password and rejects others', async () => {
    const h = await hashPassword('a long fallback password');
    expect(h).toMatch(/^\$argon2id\$/);
    expect(h).not.toContain('fallback');
    expect(await verifyPassword(h, 'a long fallback password')).toBe(true);
    expect(await verifyPassword(h, 'wrong')).toBe(false);
    expect(await verifyPassword('garbage', 'x')).toBe(false);
  }, 20_000);
});

describe('utilities', () => {
  it('zeroizes buffers and compares in constant time', async () => {
    const b = await randomBytes(16);
    const copy = b.slice();
    expect(await constantTimeEqual(b, copy)).toBe(true);
    expect(await constantTimeEqual(b, new Uint8Array(15))).toBe(false);
    await zeroize(b, undefined, null);
    expect(b.every((x) => x === 0)).toBe(true);
  });
});

describe('agent config signing (ADR 0024)', () => {
  it('derives a stable key pair from the master key and verifies only untampered messages', async () => {
    const { agentSigningKeyPair, signDetached, verifyDetached } = await import('./signing.ts');
    const master = new Uint8Array(32).fill(7);
    const a = await agentSigningKeyPair(master);
    const b = await agentSigningKeyPair(master);
    expect(a.publicKey).toEqual(b.publicKey);
    expect(a.publicKey).toHaveLength(32);
    expect((await agentSigningKeyPair(new Uint8Array(32).fill(8))).publicKey).not.toEqual(a.publicKey);
    const sig = await signDetached(a.secretKey, '{"cidrs":["192.168.1.0/24"]}');
    expect(sig).toHaveLength(64);
    expect(await verifyDetached(a.publicKey, '{"cidrs":["192.168.1.0/24"]}', sig)).toBe(true);
    expect(await verifyDetached(a.publicKey, '{"cidrs":["0.0.0.0/0"]}', sig)).toBe(false);
    expect(await verifyDetached(a.publicKey, 'x', new Uint8Array(3))).toBe(false);
  });
});
