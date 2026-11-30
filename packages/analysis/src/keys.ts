import {
  CS_BYTES,
  CryptoError,
  hkdf,
  hmacSha256,
  householdReuseKey,
  reuseTag,
  toBase64Url,
  utf8,
} from '@hirz/crypto';

/**
 * Keys derived from the Client Secret in the client (ADR 0012). The CS and these keys never leave the
 * browser worker / CLI process.
 */
export interface AnalysisKeys {
  reuse: Uint8Array;
  username: Uint8Array;
  /** Household reuse key (ADR 0019), only while the member holds the HRK. */
  household?: Uint8Array;
}

export async function analysisKeys(cs: Uint8Array, hrk?: Uint8Array): Promise<AnalysisKeys> {
  if (cs.length !== CS_BYTES) throw new CryptoError('invalid client secret');
  return {
    reuse: await hkdf(cs, 'hirz-reuse-v1'),
    username: await hkdf(cs, 'hirz-username-v1'),
    ...(hrk ? { household: await householdReuseKey(hrk) } : {}),
  };
}

export const normalizeUsername = (u: string): string => u.trim().normalize('NFKC').toLowerCase();

/** HMAC(username key, normalised username) truncated to 96 bits, base64url (16 chars). */
export async function usernameIndex(keys: AnalysisKeys, username: string): Promise<string> {
  const mac = await hmacSha256(keys.username, utf8(normalizeUsername(username)));
  return toBase64Url(mac.subarray(0, 12));
}

/** HMAC(reuse key, password) truncated to 96 bits (PLAN §5.1). Password is used exactly as stored. */
export const passwordReuseTag = (keys: AnalysisKeys, password: string): Promise<string> =>
  reuseTag(keys.reuse, password);
