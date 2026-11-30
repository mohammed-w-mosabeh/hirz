/** Password-manager exports parsed in the browser worker or CLI (ADR 0012). Never sent to the server. */

export const SOURCE_TYPES = [
  'bitwarden',
  '1password',
  'chromium',
  'firefox',
  'keepassxc',
  'apple',
  'protonpass',
  'lastpass',
  'dashlane',
  'keepass2',
  'enpass',
  'nordpass',
  'generic',
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export interface VaultItem {
  name: string | null;
  urls: string[];
  username: string | null;
  /** Plaintext. Lives only in worker memory and is dropped after analysis. */
  password: string | null;
  hasTotp: boolean;
  hasPasskey: boolean;
  /** When the password last changed if the format says, else the item's modification time (ms). */
  modifiedAt: number | null;
}

export interface ParseResult {
  source: SourceType;
  items: VaultItem[];
  /** Entries that aren't logins (notes, cards…) or that have no password and no URL. */
  skipped: number;
}

export type ImportErrorCode =
  'unknown_format' | 'encrypted_export' | 'invalid_file' | 'too_large' | 'too_many_items' | 'invalid_mapping';

export class ImportError extends Error {
  readonly code: ImportErrorCode;
  constructor(code: ImportErrorCode) {
    super(`import failed: ${code}`);
    this.name = 'ImportError';
    this.code = code;
  }
}

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_ITEMS = 20_000;

const nonEmpty = (s: unknown): string | null => {
  if (typeof s !== 'string') return null;
  const t = s.trim();
  return t ? t : null;
};
export const str = nonEmpty;

/** Password values are kept exactly (no trim), but empty means none. */
export const pw = (s: unknown): string | null => (typeof s === 'string' && s.length > 0 ? s : null);

/** Parse a date in ms, seconds, or ISO/RFC form. Implausible values (before 1995 / far future) → null. */
export function toMs(v: unknown): number | null {
  let n: number | null = null;
  if (typeof v === 'number' && Number.isFinite(v)) n = v;
  else if (typeof v === 'string' && v.trim()) {
    const s = v.trim();
    n = /^\d+(\.\d+)?$/.test(s) ? Number(s) : Date.parse(s);
  }
  if (n === null || !Number.isFinite(n) || n <= 0) return null;
  if (n < 1e11) n *= 1000; // seconds
  return n > 788_918_400_000 && n < 4_102_444_800_000 ? Math.round(n) : null;
}

/** Keep only http(s)-like URLs and bare hostnames; drop android://, app ids, etc. */
export function cleanUrls(values: unknown[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    const s = nonEmpty(v);
    if (!s) continue;
    for (const part of s.split(/[\s,]+/)) {
      if (!part) continue;
      if (/^https?:\/\//i.test(part) || /^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(\/.*)?$/i.test(part))
        out.push(part);
    }
  }
  return [...new Set(out)];
}

export function finish(source: SourceType, raw: VaultItem[], skippedBefore = 0): ParseResult {
  if (raw.length > MAX_ITEMS) throw new ImportError('too_many_items');
  const items = raw.filter((i) => i.password !== null || i.urls.length > 0);
  return { source, items, skipped: skippedBefore + raw.length - items.length };
}
