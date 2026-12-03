/** The `?oidc=` result the server sends the browser back with (ADR 0038). */
export const OIDC_RESULTS = [
  'linked',
  'taken',
  'failed',
  'denied',
  'expired',
  'unlinked',
  'unavailable',
] as const;
export type OidcResult = (typeof OIDC_RESULTS)[number];

export function oidcResult(): OidcResult | null {
  const v = new URLSearchParams(window.location.search).get('oidc');
  return (OIDC_RESULTS as readonly string[]).includes(v ?? '') ? (v as OidcResult) : null;
}
