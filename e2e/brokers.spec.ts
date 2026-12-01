import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

/** Data brokers (ADR 0033): the letter is made in the page; personal details never reach the server. */

let server: Server;
test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async () => {
  await server.stop();
});

test('brokers: a deletion letter is generated locally and only the request record is saved', async ({
  page,
}) => {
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

  await page.getByRole('link', { name: 'Data brokers', exact: true }).click();
  await page
    .locator('[data-broker="cur:acxiom-uk"]')
    .getByRole('button', { name: 'Write a deletion request' })
    .click();
  const letter = page.locator('[data-letter="Acxiom UK"]');
  await letter.getByLabel('Your full name').fill('Mona Markerson');
  await letter.getByLabel('Your email address').fill('mona.marker@example.test');
  await letter.getByLabel(/Other details/).fill('12 Marker Road, Leeds');
  const text = letter.getByTestId('letter-text');
  await expect(text).toHaveValue(/UK GDPR Articles 17 and 21/);
  await expect(text).toHaveValue(/- Email: mona\.marker@example\.test/);
  await expect(text).toHaveValue(/- 12 Marker Road, Leeds/);
  await letter.getByRole('button', { name: 'I sent it' }).click();

  const row = page.locator('[data-request="Acxiom UK"]');
  await expect(row).toContainText('UK GDPR');
  await expect(row).toContainText('Waiting for an answer');
  await row.getByRole('button', { name: 'They confirmed' }).click();
  await expect(row).toContainText('Deleted (confirmed)');

  // A username identity (ADR 0034): added, and its check is off until the provider is on.
  await page.getByRole('link', { name: 'Identities & breaches', exact: true }).click();
  await page.getByLabel('Type', { exact: true }).selectOption('username');
  await page.getByLabel('Username (handle)').fill('@mona-handle');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('[data-handle-exposure]')).toContainText('The username check is off');

  // Programs (ADR 0035): start one and tick a manual step.
  await page.getByRole('link', { name: 'Programs', exact: true }).click();
  const pm = page.locator('[data-program="password_manager"]');
  await pm.getByRole('button', { name: 'Start' }).click();
  await expect(pm.getByText('0 of 7 steps done').first()).toBeVisible();
  await pm.locator('[data-step="manual:pm_choose"]').getByRole('button', { name: 'Done' }).click();
  await expect(pm.locator('[data-step="manual:pm_choose"]')).toHaveAttribute('data-done', 'true');
  await expect(pm.locator('[data-step="manual:pm_emergency_kit"]')).toContainText('Write down');

  // Achievements (ADR 0036): the badge grid, and the opt-out.
  await page.getByRole('link', { name: 'Achievements', exact: true }).click();
  await expect(page.locator('[data-achievement="broker_request"]')).toHaveAttribute('data-earned', 'true');
  await expect(page.locator('[data-achievement="score_90"]')).toHaveAttribute('data-earned', 'false');
  await page.getByRole('button', { name: 'Turn off badges' }).click();
  await expect(page.getByText('Badges are off.')).toBeVisible();
  await page.getByRole('button', { name: 'Turn on badges' }).click();
  await expect(page.locator('[data-achievement="broker_request"]')).toHaveAttribute('data-earned', 'true');

  const all = sent.join('\n');
  expect(all).not.toContain('Marker');
  expect(all).not.toContain('marker@example.test');
  expect(violations).toEqual([]);
});
