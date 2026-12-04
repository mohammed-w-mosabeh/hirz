import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

/** Personal API tokens (ADR 0040): created in Settings, shown once, usable with curl-style requests. */

let server: Server;
test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async () => server.stop());

test('api tokens: create a read token, use it, revoke it', async ({ page, request }) => {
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

  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  const card = page.getByTestId('api-tokens');
  await expect(card).toContainText('No API tokens.');
  await card.getByLabel('Name', { exact: true }).fill('Homepage');
  await card.getByRole('button', { name: 'Create token' }).click();
  const token = (await card.getByTestId('new-token').textContent())!.trim();
  expect(token).toMatch(/^hirz_pat_/);
  await expect(card).toContainText('never used');

  const auth = { authorization: `Bearer ${token}` };
  expect((await request.get(`${server.url}/api/v1/score`, { headers: auth })).ok()).toBe(true);
  const write = await request.post(`${server.url}/api/v1/accounts`, {
    headers: { ...auth, origin: server.url },
    data: { domain: 'example.com' },
  });
  expect(write.status()).toBe(403);

  await page.reload();
  await expect(card).toContainText('last used');
  await expect(card.getByTestId('new-token')).toHaveCount(0); // shown once
  await card.getByRole('button', { name: 'Revoke' }).click();
  await expect(card).toContainText('No API tokens.');
  expect((await request.get(`${server.url}/api/v1/score`, { headers: auth })).status()).toBe(401);
  expect(violations).toEqual([]);
});
