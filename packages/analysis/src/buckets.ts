/** Coarse buckets sent instead of exact values (PLAN §5.1). */

export const LENGTH_BUCKETS = ['lt8', '8to11', '12to15', '16to19', '20plus'] as const;
export type LengthBucket = (typeof LENGTH_BUCKETS)[number];

export function lengthBucket(password: string): LengthBucket {
  const n = [...password].length; // code points, not UTF-16 units
  if (n < 8) return 'lt8';
  if (n < 12) return '8to11';
  if (n < 16) return '12to15';
  if (n < 20) return '16to19';
  return '20plus';
}

export const CRACK_BUCKETS = ['instant', 'minutes', 'hours', 'days', 'months', 'years', 'centuries'] as const;
export type CrackBucket = (typeof CRACK_BUCKETS)[number];

/** Seconds to crack (offline, slow hash) → bucket. */
export function crackBucket(seconds: number): CrackBucket {
  if (!(seconds >= 60)) return 'instant';
  if (seconds < 3600) return 'minutes';
  if (seconds < 86_400) return 'hours';
  if (seconds < 86_400 * 31) return 'days';
  if (seconds < 86_400 * 365) return 'months';
  if (seconds < 86_400 * 365 * 100) return 'years';
  return 'centuries';
}
