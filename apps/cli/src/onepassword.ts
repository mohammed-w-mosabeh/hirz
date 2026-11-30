import type { VaultItem } from '@hirz/importers';

/**
 * `op item get - --reveal --format json` output → VaultItem[] (ADR 0020). Field `purpose`
 * (USERNAME/PASSWORD) and `type` (OTP) are documented; `urls[].href` and `updated_at` are read
 * defensively because the reference pages don't show them in JSON.
 */
interface OpField {
  purpose?: string;
  type?: string;
  value?: unknown;
}
interface OpItem {
  title?: unknown;
  category?: unknown;
  fields?: OpField[];
  urls?: { href?: unknown }[];
  updated_at?: unknown;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

export function mapOpItems(items: unknown[]): { items: VaultItem[]; skipped: number } {
  const out: VaultItem[] = [];
  let skipped = 0;
  for (const raw of items) {
    const it = raw as OpItem;
    if (typeof it !== 'object' || it === null || (it.category !== undefined && it.category !== 'LOGIN')) {
      skipped++;
      continue;
    }
    const fields = Array.isArray(it.fields) ? it.fields : [];
    const password = str(fields.find((f) => f.purpose === 'PASSWORD')?.value);
    const urls = (Array.isArray(it.urls) ? it.urls : [])
      .map((u) => str(u?.href))
      .filter((u): u is string => !!u);
    if (!password && urls.length === 0) {
      skipped++;
      continue;
    }
    const updated = typeof it.updated_at === 'string' ? Date.parse(it.updated_at) : NaN;
    out.push({
      name: str(it.title),
      urls,
      username: str(fields.find((f) => f.purpose === 'USERNAME')?.value),
      password,
      hasTotp: fields.some((f) => typeof f.type === 'string' && f.type.toUpperCase() === 'OTP' && !!f.value),
      hasPasskey: fields.some((f) => typeof f.type === 'string' && f.type.toUpperCase() === 'PASSKEY'),
      modifiedAt: Number.isFinite(updated) ? updated : null,
    });
  }
  return { items: out, skipped };
}

/** `op` prints a JSON array, one object, or several objects back to back: accept all three. */
export function parseJsonStream(text: string): unknown[] {
  const t = text.trim();
  if (!t) return [];
  try {
    const v: unknown = JSON.parse(t);
    return Array.isArray(v) ? v : [v];
  } catch {
    /* concatenated objects */
  }
  const out: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') {
      if (depth++ === 0) start = i;
    } else if (c === '}' && --depth === 0) out.push(JSON.parse(t.slice(start, i + 1)));
  }
  if (depth !== 0) throw new Error('truncated JSON from op');
  return out;
}
