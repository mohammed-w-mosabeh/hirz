import { Workbox } from 'workbox-window';

/** Register the service worker (production only). The URL passes through the Trusted Types policy. */
export function registerServiceWorker(): void {
  if (import.meta.env.DEV || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  const wb = new Workbox('/sw.js', { scope: '/' });
  wb.register().catch((err: unknown) => console.error('service worker registration failed', err));
}
