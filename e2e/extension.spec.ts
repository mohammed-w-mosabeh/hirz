import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Worker } from '@playwright/test';

/**
 * Browser extension (ADR 0047) in real Chromium: the background worker judges the active tab against the
 * stored digest and sets the badge; the pages render their messages. The digest is seeded directly: the
 * host-permission prompt for the server can't be accepted by automation.
 */

const DIST = join(import.meta.dirname, '..', 'apps', 'extension', 'dist');
let ctx: BrowserContext;
let sw: Worker;
let extId: string;

test.beforeAll(() => {
  if (!existsSync(join(DIST, 'manifest.json')))
    execFileSync('pnpm', ['--filter', '@hirz/extension', 'build'], { stdio: 'inherit' });
});

test.beforeEach(async () => {
  ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'hirz-ext-')), {
    channel: 'chromium',
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
  sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  extId = new URL(sw.url()).host;
  await sw.evaluate(() =>
    chrome.storage.local.set({
      serverUrl: 'https://hirz.test',
      token: `hirz_pat_${'a'.repeat(43)}`,
      syncedAt: Date.now(),
      digest: {
        generatedAt: Date.now(),
        twofa: { 'example.com': ['totp', 'u2f'] },
        passkeys: { 'passkeys.test': 'passwordless' },
        accounts: [
          { domain: 'example.com', tier: 'critical', methods: [] },
          { domain: 'passkeys.test', tier: 'high', methods: ['totp'] },
        ],
      },
    }),
  );
  await ctx.route(/^https:\/\/[a-z.]+\.(com|test)\//, (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Sign in</title><p>Sign in</p>' }),
  );
});
test.afterEach(async () => ctx.close());

const badgeOfActiveTab = () =>
  sw.evaluate(async () => {
    const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return chrome.action.getBadgeText({ tabId: t!.id! });
  });

test('extension: badge for a tracked account without 2FA, passkey tip, quiet elsewhere', async () => {
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto('https://login.example.com/');
  await expect.poll(badgeOfActiveTab).toBe('2FA');
  await page.goto('https://www.passkeys.test/');
  await expect.poll(badgeOfActiveTab).toBe('PK');
  await page.goto('https://unrelated.com/');
  await expect.poll(badgeOfActiveTab).toBe('');
});

test('extension: popup and options render their messages', async () => {
  const popup = await ctx.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  // The popup opened as a tab is itself the active tab: nothing to judge, but connected and synced.
  await expect(popup.locator('#root')).toContainText('Nothing to check on this page.');
  await expect(popup.locator('#root')).toContainText('Updated');
  const options = await ctx.newPage();
  await options.goto(`chrome-extension://${extId}/options.html`);
  await expect(options.getByRole('heading', { name: 'Connect to Hirz' })).toBeVisible();
  await expect(options.getByLabel('Hirz server address')).toHaveValue('https://hirz.test');
  await options.getByLabel('Hirz server address').fill('http://hirz.example.com');
  await options.getByLabel('Personal API token (read only)').fill(`hirz_pat_${'b'.repeat(43)}`);
  await options.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(options.getByRole('status')).toHaveText('Enter the https address of your Hirz server.');
});
