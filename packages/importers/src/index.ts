import { parseCsvExport } from './csv-formats.ts';
import {
  isBitwardenJson,
  isProtonPassJson,
  parseBitwardenJson,
  parseOnePuxData,
  parseProtonPassJson,
} from './json-formats.ts';
import { ImportError, MAX_FILE_BYTES, type ParseResult, type SourceType } from './types.ts';
import { isZip, readZipEntry } from './zip.ts';
import { parseGenericCsv } from './generic-csv.ts';
import { isEnpassJson, isKeePassXml, parseEnpassJson, parseKeePassXml } from './more-formats.ts';

export * from './types.ts';
export { parseCsv, csvRecords } from './csv.ts';
export { CSV_FORMATS, detectCsv, parseCsvExport } from './csv-formats.ts';
export { parseBitwardenJson, parseOnePuxData, parseProtonPassJson } from './json-formats.ts';
export { readZipEntry } from './zip.ts';
export * from './history.ts';
export { parseEnpassJson, parseKeePassXml } from './more-formats.ts';
export { parseXml } from './xml.ts';
export {
  MAPPING_FIELDS,
  csvHeader,
  guessMapping,
  parseGenericCsv,
  parseMappingArg,
  validateMapping,
  type CsvMapping,
  type MappingField,
} from './generic-csv.ts';

/**
 * Parse any supported export. Detection: zip → 1PUX; JSON → Bitwarden / Proton Pass; else CSV by header.
 * `expected` (from the UI picker) narrows CSV detection when headers are ambiguous. `generic` needs a
 * column `mapping` (ADR 0021).
 */
export async function parseExport(
  bytes: Uint8Array,
  expected?: SourceType,
  mapping?: unknown,
): Promise<ParseResult> {
  if (bytes.length > MAX_FILE_BYTES) throw new ImportError('too_large');
  if (isZip(bytes)) {
    return parseOnePuxData(parseJson(new TextDecoder().decode(await readZipEntry(bytes, 'export.data'))));
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ImportError('invalid_file');
  }
  if (expected === 'generic') return parseGenericCsv(text, mapping);
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  if (trimmed.startsWith('{')) {
    const d = parseJson(trimmed);
    if (d.encrypted === true) throw new ImportError('encrypted_export');
    if (isEnpassJson(d)) return parseEnpassJson(d);
    if (isBitwardenJson(d)) return parseBitwardenJson(d);
    if (isProtonPassJson(d)) return parseProtonPassJson(d);
    if (Array.isArray(d.accounts)) return parseOnePuxData(d);
    throw new ImportError('unknown_format');
  }
  if (trimmed.startsWith('<')) {
    if (isKeePassXml(trimmed)) return parseKeePassXml(trimmed);
    throw new ImportError('unknown_format');
  }
  return parseCsvExport(text, expected);
}

function parseJson(text: string): Record<string, unknown> {
  try {
    const d: unknown = JSON.parse(text);
    if (d && typeof d === 'object' && !Array.isArray(d)) return d as Record<string, unknown>;
  } catch {
    /* fallthrough */
  }
  throw new ImportError('invalid_file');
}
