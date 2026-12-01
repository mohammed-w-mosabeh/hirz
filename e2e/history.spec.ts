import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

/** Browser-history import (ADR 0029): parsed in the page, only ticked domains are sent. */

let server: Server;
test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async () => {
  await server.stop();
});

test('history import: only the ticked domain names leave the browser', async ({ page }) => {
  const violations = watchViolations(page);
  const sent: string[] = [];
  page.on('request', (r) => sent.push(`${r.url()}\n${r.postData() ?? ''}`));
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

  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  await page.getByTestId('history-open').click();
  const history = {
    'Browser History': [
      { url: 'https://www.forum-hirz.com/login?secret-history-marker', title: 'Sign in' },
      { url: 'https://shop-hirz.com/account', title: 'My account' },
      { url: 'https://news-hirz.com/private-article-marker', title: 'News' },
    ],
  };
  await page.getByLabel('History file').setInputFiles({
    name: 'BrowserHistory.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(history)),
  });
  const list = page.getByTestId('history-candidates');
  await expect(list).toContainText('Found 3 sites');
  // Only likely accounts are listed and preselected; untick one.
  await expect(list.locator('[data-candidate]')).toHaveCount(2);
  await list.locator('[data-candidate="shop-hirz.com"]').getByRole('checkbox').uncheck();
  await list.getByRole('button', { name: 'Add 1 site' }).click();
  await expect(page.getByText(/Added 1 site/)).toBeVisible();
  await expect(page.locator('[data-account="forum-hirz.com"]')).toBeVisible();
  await expect(page.locator('[data-account="shop-hirz.com"]')).toHaveCount(0);

  const all = sent.join('\n');
  expect(all).not.toContain('marker');
  expect(all).not.toContain('news-hirz.com');
  expect(all).not.toContain('shop-hirz.com');
  expect(violations).toEqual([]);
});
