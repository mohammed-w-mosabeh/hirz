import { csvRecords } from './csv.ts';
import { cleanUrls, finish, ImportError, pw, str, toMs, type ParseResult, type VaultItem } from './types.ts';

/**
 * Generic CSV importer (ADR 0021): the user maps the file's columns to fields. Column names are the
 * lowercased, trimmed header cells (as `csvRecords` produces them).
 */
export const MAPPING_FIELDS = ['url', 'name', 'username', 'password', 'totp', 'modified'] as const;
export type MappingField = (typeof MAPPING_FIELDS)[number];
export type CsvMapping = { url: string; password: string } & Partial<
  Record<Exclude<MappingField, 'url' | 'password'>, string>
>;

export const MAX_COLUMNS = 200;
const MAX_COLUMN_NAME = 100;

/** The header of a CSV file: column names and data-row count. No cell values. */
export function csvHeader(text: string): { columns: string[]; rows: number } {
  const { header, records } = csvRecords(text);
  const columns = [...new Set(header.filter((h) => h && h.length <= MAX_COLUMN_NAME))];
  if (columns.length === 0 || header.length > MAX_COLUMNS) throw new ImportError('invalid_file');
  return { columns, rows: records.length };
}

const GUESSES: Record<MappingField, RegExp> = {
  url: /^(url|uri|website|web site|site|login_uri|login uri|address|link|hostname|domain)$/,
  name: /^(name|title|account|service|label|item)$/,
  username: /^(username|user name|user|login|login_username|email|e-mail|account name|userid|user id)$/,
  password: /^(password|pass|passwd|pwd|login_password|secret)$/,
  totp: /^(totp|otp|otpauth|2fa|mfa|one-time password|login_totp|otp secret)$/,
  modified: /^(modified|last modified|updated|last updated|modifytime|password changed|changed)$/,
};

/** A best-effort starting mapping from common header names. */
export function guessMapping(columns: string[]): Partial<Record<MappingField, string>> {
  const out: Partial<Record<MappingField, string>> = {};
  const used = new Set<string>();
  for (const f of MAPPING_FIELDS) {
    const c = columns.find((col) => !used.has(col) && GUESSES[f].test(col));
    if (c) {
      out[f] = c;
      used.add(c);
    }
  }
  return out;
}

/** Check a mapping against the header. url and password are required; one column per field. */
export function validateMapping(m: unknown, columns: string[]): CsvMapping {
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new ImportError('invalid_mapping');
  const set = new Set(columns);
  const out: Record<string, string> = {};
  const used = new Set<string>();
  for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
    if (v === undefined || v === null || v === '') continue;
    if (!(MAPPING_FIELDS as readonly string[]).includes(k) || typeof v !== 'string')
      throw new ImportError('invalid_mapping');
    const col = v.trim().toLowerCase();
    if (!set.has(col) || used.has(col)) throw new ImportError('invalid_mapping');
    used.add(col);
    out[k] = col;
  }
  if (!out.url || !out.password) throw new ImportError('invalid_mapping');
  return out as CsvMapping;
}

export function parseGenericCsv(text: string, mapping: unknown): ParseResult {
  const { header, records } = csvRecords(text);
  const m = validateMapping(mapping, header);
  const items: VaultItem[] = records.map((r) => ({
    name: m.name ? str(r[m.name]) : null,
    urls: cleanUrls([r[m.url]]),
    username: m.username ? str(r[m.username]) : null,
    password: pw(r[m.password]),
    hasTotp: m.totp ? !!str(r[m.totp]) : false,
    hasPasskey: false,
    modifiedAt: m.modified ? toMs(r[m.modified]) : null,
  }));
  return finish('generic', items);
}

/** Parse the CLI form `url=Website,password=Pass,…` (column names may contain spaces, not commas). */
export function parseMappingArg(arg: string): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  for (const part of arg.split(',')) {
    const i = part.indexOf('=');
    if (i <= 0) throw new ImportError('invalid_mapping');
    const k = part.slice(0, i).trim();
    if (k in out) throw new ImportError('invalid_mapping');
    out[k] = part.slice(i + 1).trim();
  }
  return out;
}
