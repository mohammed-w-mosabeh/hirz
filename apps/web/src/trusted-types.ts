/**
 * Trusted Types default policy (CSP: `require-trusted-types-for 'script'; trusted-types default`).
 * Only same-origin script URLs are allowed (service worker registration). HTML and script strings are
 * always rejected: nothing in Hirz should ever build markup from strings.
 */
interface TrustedTypePolicyFactoryLike {
  createPolicy(
    name: string,
    rules: {
      createScriptURL?: (s: string) => string;
      createHTML?: (s: string) => string;
      createScript?: (s: string) => string;
    },
  ): unknown;
}

export function installTrustedTypesPolicy(): void {
  const tt = (globalThis as { trustedTypes?: TrustedTypePolicyFactoryLike }).trustedTypes;
  if (!tt) return;
  tt.createPolicy('default', {
    createScriptURL(input) {
      const url = new URL(input, location.origin);
      if (url.origin !== location.origin) throw new TypeError('cross-origin script URL blocked');
      return url.href;
    },
    createHTML() {
      throw new TypeError('HTML sinks are disabled in Hirz');
    },
    createScript() {
      throw new TypeError('script sinks are disabled in Hirz');
    },
  });
}
