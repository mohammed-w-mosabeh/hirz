import { parse as parseDomain } from 'tldts';

/** Registrable domain (eTLD+1) of a URL or hostname via the Public Suffix List; null for IPs/invalid. */
export function registrableDomain(url: string): string | null {
  const r = parseDomain(url, { allowPrivateDomains: false });
  if (r.isIp || !r.domain || !r.isIcann) return null;
  return r.domain.toLowerCase();
}
