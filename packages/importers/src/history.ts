import { ImportError } from './types.ts';
import { isZip, readZipEntry } from './zip.ts';

/**
 * Browser-history exports parsed in the browser (PLAN §2.3, ADR 0029). Only hostnames and the account
 * signal leave this function; the history itself (full URLs, titles, times) is dropped here and never
 * sent to the server.
 *
 * Formats: Google Takeout Chrome `BrowserHistory.json`, Takeout My Activity JSON (`titleUrl`), Safari
 * "Export Browsing Data" `History.json`, either inside a zip, and any text/CSV with http(s) URLs.
 */

export const HISTORY_FORMATS = ['takeout_chrome', 'takeout_activity', 'safari', 'text'] as const;
export type HistoryFormat = (typeof HISTORY_FORMATS)[number];

export interface HostVisits {
  host: string;
  visits: number;
  /** Visits whose URL looks like signing in or managing an account. */
  accountVisits: number;
}

export interface HistoryResult {
  format: HistoryFormat;
  hosts: HostVisits[];
  urls: number;
}

/** A zip (Takeout, Safari) is read whole into memory; above this, extract the JSON file first. */
export const MAX_HISTORY_BYTES = 200 * 1024 * 1024;
const MAX_ENTRY_BYTES = 150 * 1024 * 1024;
export const MAX_HISTORY_URLS = 2_000_000;

const ACCOUNT_PATH =
  /\/(log-?in|log-?on|sign-?in|sign_in|signin|sign-?up|register|join|auth|oauth2?|sso|account|accounts|my-?account|profile|settings|security|password|2fa|mfa|checkout|billing|dashboard)(?=[/?#._-]|$)/i;
const ACCOUNT_HOST = /^(accounts?|login|signin|auth|id|sso|my|secure|portal|dashboard|app)\./i;

/** Whether a URL looks like a sign-in or account page. */
export function looksLikeAccount(u: URL): boolean {
  return ACCOUNT_HOST.test(u.hostname) || ACCOUNT_PATH.test(u.pathname);
}

const historyEntry = (n: string) => {
  const base = n.split('/').pop()?.toLowerCase() ?? '';
  return base === 'browserhistory.json' || base === 'history.json';
};

export async function parseHistory(bytes: Uint8Array): Promise<HistoryResult> {
  if (bytes.length > MAX_HISTORY_BYTES) throw new ImportError('too_large');
  if (isZip(bytes)) bytes = await readZipEntry(bytes, historyEntry, MAX_ENTRY_BYTES);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ImportError('invalid_file');
  }
  text = text.replace(/^\uFEFF/, '');
  const head = text.trimStart()[0];
  if (head === '{' || head === '[') {
    let d: unknown;
    try {
      d = JSON.parse(text);
    } catch {
      throw new ImportError('invalid_file');
    }
    const json = fromJson(d);
    if (!json) throw new ImportError('unknown_format');
    return tally(json.format, json.urls);
  }
  return tally('text', fromText(text));
}

type Visit = { url: unknown; count?: unknown };

function fromJson(d: unknown): { format: HistoryFormat; urls: Visit[] } | null {
  if (Array.isArray(d)) {
    // Takeout My Activity: [{ header, title, titleUrl, time, products }]; else a plain list.
    const activity = d.some((e) => typeof obj(e).titleUrl === 'string');
    return {
      format: activity ? 'takeout_activity' : 'text',
      urls: d.map((e) => ({ url: typeof e === 'string' ? e : (obj(e).titleUrl ?? obj(e).url) })),
    };
  }
  const o = obj(d);
  if (Array.isArray(o['Browser History'])) {
    return {
      format: 'takeout_chrome',
      urls: (o['Browser History'] as unknown[]).map((e) => ({ url: obj(e).url })),
    };
  }
  if (Array.isArray(o.history)) {
    return {
      format: 'safari',
      urls: (o.history as unknown[]).map((e) => ({ url: obj(e).url, count: obj(e).visit_count })),
    };
  }
  return null;
}

function fromText(text: string): Visit[] {
  const out: Visit[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>,;]+/gi)) {
    out.push({ url: m[0] });
    if (out.length > MAX_HISTORY_URLS) throw new ImportError('too_many_items');
  }
  return out;
}

function tally(format: HistoryFormat, visits: Visit[]): HistoryResult {
  if (visits.length > MAX_HISTORY_URLS) throw new ImportError('too_many_items');
  const hosts = new Map<string, HostVisits>();
  let urls = 0;
  for (const v of visits) {
    if (typeof v.url !== 'string' || v.url.length > 4096) continue;
    let u: URL;
    try {
      u = new URL(v.url);
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    if (!host.includes('.')) continue;
    const n =
      typeof v.count === 'number' && Number.isFinite(v.count) && v.count > 0 ? Math.floor(v.count) : 1;
    const h = hosts.get(host) ?? { host, visits: 0, accountVisits: 0 };
    h.visits += n;
    if (looksLikeAccount(u)) h.accountVisits += n;
    hosts.set(host, h);
    urls++;
  }
  if (urls === 0) throw new ImportError('unknown_format');
  return { format, hosts: [...hosts.values()], urls };
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
