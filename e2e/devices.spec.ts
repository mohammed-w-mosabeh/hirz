import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

/** Devices with guided checks (ADR 0030). */

let server: Server;
test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async () => {
  await server.stop();
});

test('devices: add a phone, answer the guided checks, a "no" becomes a finding', async ({ page }) => {
  const violations = watchViolations(page);
  await addVirtualAuthenticator(page);
  await page.goto(`${server.url}/setup`);
  await page.getByRole('radio', { name: 'English' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Setup code').fill(SETUP_CODE);
  await page.getByLabel('Your name').fill('Mona');
  await page.getByLabel('Username').fill('mona');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Create passkey' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  const key = (await page.getByTestId('master-key').textContent())!.trim();
  await page.getByLabel(/Type the last 6 characters/).fill(key.slice(-6));
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Mona' })).toBeVisible();

  await page.getByRole('link', { name: 'Devices', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Work phone');
  await page.getByLabel('System', { exact: true }).selectOption('ios');
  await page.getByRole('button', { name: 'Add device' }).click();

  const card = page.locator('[data-device="Work phone"]');
  const q = (check: string) => card.locator(`[data-question="${check}"]`);
  await q('screen_lock').getByRole('radio', { name: 'No', exact: true }).check();
  await q('auto_updates').getByRole('radio', { name: 'Yes', exact: true }).check();
  await q('screen_lock').getByText('How to check').click();
  await expect(q('screen_lock')).toContainText('Face ID');
  await card.getByRole('button', { name: 'Save answers' }).click();
  await expect(card.getByText(/next check is due in six months/)).toBeVisible();
  await expect(card.locator('[data-check="screen_lock"]')).toHaveAttribute('data-answer', 'no');

  await page.getByRole('link', { name: 'Findings', exact: true }).click();
  await expect(page.getByText(/Work phone.*: no screen lock/)).toBeVisible();
  expect(violations).toEqual([]);
});
