import { expect, test } from '@playwright/test';
import { startServer, watchViolations, type Server } from './server.ts';

/** Demo mode (ADR 0018): credential-less entry, seeded data, read-only, en + ar. */

let server: Server;
test.beforeEach(async () => {
  server = await startServer(undefined, { HIRZ_DEMO_MODE: 'true' });
});
test.afterEach(async () => {
  await server.stop();
});

test('enter the demo, browse seeded data, switch to Arabic locally, writes are refused', async ({ page }) => {
  const violations = watchViolations(page);
  await page.goto(server.url);
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel('Username')).toHaveCount(0);
  await page.getByRole('button', { name: 'Explore the demo' }).click();

  await expect(page.getByText("You're exploring the Hirz demo.", { exact: false })).toBeVisible();
  await expect(page.getByText('Welcome, Demo')).toBeVisible();

  await page.getByRole('link', { name: 'Findings' }).click();
  await expect(page.getByText('demoshop.example').first()).toBeVisible();

  // Language switch stays on the device (no PATCH /me in demo mode) and sticks.
  const patches: string[] = [];
  page.on('request', (r) => r.method() !== 'GET' && patches.push(`${r.method()} ${r.url()}`));
  await page.getByRole('button', { name: 'Language' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByText('أنت تستكشف النسخة التجريبية', { exact: false })).toBeVisible();
  expect(patches).toEqual([]);

  // The API itself refuses writes.
  const res = await page.request.patch(`${server.url}/api/v1/me`, { data: { locale: 'en' } });
  expect(res.status()).toBe(403);
  expect(violations).toEqual([]);
});

test('reports: posture report and emergency kit render from the seeded data and print without the app chrome', async ({
  page,
}) => {
  const violations = watchViolations(page);
  await page.goto(server.url);
  await page.getByRole('button', { name: 'Explore the demo' }).click();
  await page.getByRole('link', { name: 'Reports' }).click();
  await expect(page.getByRole('heading', { name: 'Security posture report' })).toBeVisible();
  await expect(page.locator('[data-report-score]')).toContainText('/ 100');
  await expect(page.locator('[data-report-findings]')).toBeVisible();

  await page.getByRole('tab', { name: 'Emergency kit' }).click();
  await expect(page.getByRole('heading', { name: 'Emergency kit', exact: true })).toBeVisible();
  await expect(page.getByText('never the codes themselves', { exact: false })).toBeVisible();
  await expect(page.locator('[data-kit-accounts]')).toBeVisible();

  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(page.locator('[data-sheet]')).toBeVisible();
  expect(violations).toEqual([]);
});
