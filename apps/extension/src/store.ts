import type { ExtensionDigest } from '@hirz/shared';

/** What the extension keeps in `storage.local` (never synced to other browsers). */
export interface Settings {
  serverUrl: string;
  token: string;
}
export interface SyncState {
  digest: ExtensionDigest | null;
  syncedAt: number | null;
  error: string | null;
}

export const TOKEN_RE = /^hirz_pat_[A-Za-z0-9_-]{43}$/;

/** `https://hirz.example.com/anything` → `https://hirz.example.com`; http only for localhost. */
export function normalizeServerUrl(input: string): string | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
  if (u.username || u.password) return null;
  return u.origin;
}

export async function loadSettings(): Promise<Settings | null> {
  const r = await chrome.storage.local.get(['serverUrl', 'token']);
  return typeof r.serverUrl === 'string' && typeof r.token === 'string'
    ? { serverUrl: r.serverUrl, token: r.token }
    : null;
}

export async function loadSync(): Promise<SyncState> {
  const r = await chrome.storage.local.get(['digest', 'syncedAt', 'error']);
  return {
    digest: (r.digest as ExtensionDigest | undefined) ?? null,
    syncedAt: typeof r.syncedAt === 'number' ? r.syncedAt : null,
    error: typeof r.error === 'string' ? r.error : null,
  };
}

/** Fetch the digest with the read-only token. Returns an error code instead of throwing. */
export async function fetchDigest(
  s: Settings,
  fetcher: typeof fetch = fetch,
): Promise<{ digest: ExtensionDigest } | { error: string }> {
  let res: Response;
  try {
    res = await fetcher(`${s.serverUrl}/api/v1/extension/digest`, {
      headers: { authorization: `Bearer ${s.token}`, accept: 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch {
    return { error: 'network' };
  }
  if (res.status === 401) return { error: 'unauthenticated' };
  if (res.status === 403) return { error: 'forbidden' };
  if (!res.ok) return { error: `http_${res.status}` };
  try {
    const d = (await res.json()) as ExtensionDigest;
    if (typeof d?.twofa !== 'object' || typeof d?.passkeys !== 'object' || !Array.isArray(d?.accounts))
      return { error: 'bad_response' };
    return { digest: d };
  } catch {
    return { error: 'bad_response' };
  }
}
