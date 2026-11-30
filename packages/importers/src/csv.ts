import { ImportError } from './types.ts';

/**
 * RFC 4180 CSV parser: quoted fields, doubled quotes, CRLF/LF/CR line breaks, embedded newlines, BOM.
 * Returns rows of raw strings. Unterminated quotes are an error (not silently glued together).
 */
export function parseCsv(text: string, delimiter = ','): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const n = text.length;
  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    // Skip fully blank lines.
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  };
  while (i < n) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
      i++;
    } else if (c === delimiter) {
      endField();
      i++;
    } else if (c === '\r' || c === '\n') {
      endRow();
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      field += c;
      i++;
    }
  }
  if (quoted) throw new ImportError('invalid_file');
  if (field !== '' || row.length) endRow();
  return rows;
}

/** CSV → header-keyed records. Header names are lowercased and trimmed. */
export function csvRecords(text: string): { header: string[]; records: Record<string, string>[] } {
  const rows = parseCsv(text);
  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const records = rows.slice(1).map((r) => {
    const rec = Object.create(null) as Record<string, string>;
    header.forEach((h, idx) => {
      if (h) rec[h] = r[idx] ?? '';
    });
    return rec;
  });
  return { header, records };
}
