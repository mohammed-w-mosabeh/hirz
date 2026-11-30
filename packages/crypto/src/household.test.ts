import { describe, expect, it } from 'vitest';
import {
  BOX_PUBLIC_KEY_CHARS,
  CryptoError,
  householdBoxKeyPair,
  householdReuseKey,
  keyFingerprint,
  newHrk,
  openHrk,
  randomBytes,
  reuseTag,
  SEALED_HRK_CHARS,
  sealHrk,
  toBase64Url,
} from './index.ts';

describe('household reuse key (ADR 0019)', () => {
  it('derives a stable key pair per Client Secret', async () => {
    const cs = await randomBytes(32);
    const a = await householdBoxKeyPair(cs);
    const b = await householdBoxKeyPair(cs);
    expect(a.publicKey).toEqual(b.publicKey);
    expect(toBase64Url(a.publicKey)).toHaveLength(BOX_PUBLIC_KEY_CHARS);
    const other = await householdBoxKeyPair(await randomBytes(32));
    expect(other.publicKey).not.toEqual(a.publicKey);
    await expect(householdBoxKeyPair(new Uint8Array(16))).rejects.toThrow(CryptoError);
  });

  it('seals the HRK so only the member opens it', async () => {
    const hrk = await newHrk();
    const member = await householdBoxKeyPair(await randomBytes(32));
    const outsider = await householdBoxKeyPair(await randomBytes(32));
    const sealed = await sealHrk(hrk, toBase64Url(member.publicKey));
    expect(sealed).toHaveLength(SEALED_HRK_CHARS);
    expect(await openHrk(sealed, member)).toEqual(hrk);
    await expect(openHrk(sealed, outsider)).rejects.toThrow('wrong_secret');
    // Sealing is randomised: two seals of the same HRK differ.
    expect(await sealHrk(hrk, toBase64Url(member.publicKey))).not.toBe(sealed);
  });

  it('rejects malformed inputs', async () => {
    const kp = await householdBoxKeyPair(await randomBytes(32));
    await expect(sealHrk(new Uint8Array(8), toBase64Url(kp.publicKey))).rejects.toThrow('invalid HRK');
    await expect(sealHrk(await newHrk(), toBase64Url(new Uint8Array(8)))).rejects.toThrow(
      'invalid public key',
    );
    await expect(householdReuseKey(new Uint8Array(8))).rejects.toThrow('invalid HRK');
  });

  it('household tags agree across members and differ from personal tags', async () => {
    const hrk = await newHrk();
    const k1 = await householdReuseKey(hrk);
    const k2 = await householdReuseKey(hrk.slice());
    expect(await reuseTag(k1, 'hunter2')).toBe(await reuseTag(k2, 'hunter2'));
    expect(await reuseTag(k1, 'hunter2')).not.toBe(await reuseTag(hrk, 'hunter2'));
  });

  it('fingerprints are short, stable and grouped', async () => {
    const pk = toBase64Url((await householdBoxKeyPair(await randomBytes(32))).publicKey);
    const fp = await keyFingerprint(pk);
    expect(fp).toMatch(/^([0-9A-F]{4} ){4}[0-9A-F]{4}$/);
    expect(await keyFingerprint(pk)).toBe(fp);
  });
});
