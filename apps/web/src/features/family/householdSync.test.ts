import { describe, expect, it } from 'vitest';
import { householdBoxKeyPair, keyFingerprint, randomBytes, toBase64Url } from '@hirz/crypto';
import { fingerprint } from './householdSync.ts';

describe('fingerprint', () => {
  it('matches @hirz/crypto keyFingerprint (members compare these in person)', async () => {
    for (let i = 0; i < 5; i++) {
      const pk = toBase64Url((await householdBoxKeyPair(await randomBytes(32))).publicKey);
      expect(await fingerprint(pk)).toBe(await keyFingerprint(pk));
    }
  });
});
