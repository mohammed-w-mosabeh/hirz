import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // Registered manually in src/pwa.ts through a Trusted Types policy (strict CSP, no inline script).
      injectRegister: false,
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Hirz',
        short_name: 'Hirz',
        description: 'Personal & family security posture tracker',
        theme_color: '#0f766e',
        background_color: '#0b1220',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // The import worker (zxcvbn dictionaries, libsodium, PSL) loads on demand; importing needs the server anyway.
        globIgnores: ['**/import.worker-*.js'],
        // Push and notification-click handlers (ADR 0048).
        importScripts: ['push-sw.js'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        // Offline read-only: last known profile + setup state. Nothing else from the API is cached.
        runtimeCaching: [
          {
            urlPattern: ({ url, request }) =>
              request.method === 'GET' && ['/api/v1/me', '/api/v1/setup/status'].includes(url.pathname),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'hirz-api-readonly',
              networkTimeoutSeconds: 4,
              expiration: { maxEntries: 4 },
            },
          },
        ],
      },
    }),
  ],
  build: { target: 'es2022', sourcemap: true, modulePreload: { polyfill: false } },
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://localhost:8080', changeOrigin: false } },
  },
});
