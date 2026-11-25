import { defineConfig, devices } from '@playwright/test';

/** E2E runs the production server (real CSP/Trusted Types) against the built web app. Each test
 * spawns its own server + data dir (see e2e/server.ts), so no shared webServer is configured. */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  timeout: 60_000,
  use: { trace: 'retain-on-failure', ...devices['Desktop Chrome'] },
});
