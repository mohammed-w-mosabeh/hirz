import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

/** Devices with guided checks (ADR 0030). */

const exec = promisify(execFile);

let server: Server;
let agentBin: string;
test.beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hirz-agent-e2e-'));
  agentBin = join(dir, 'hirz-agent');
  await exec('go', ['build', '-o', agentBin, './cmd/hirz-agent'], { cwd: resolve('agent') });
});
test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async () => {
  await server.stop();
});

test('devices: guided checks raise findings; a laptop checks in with the real agent', async ({ page }) => {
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

  // A laptop checks in with the real agent (read-only commands on this machine).
  await page.getByRole('link', { name: 'Devices', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Laptop');
  await page.getByLabel('Type', { exact: true }).selectOption('laptop');
  await page.getByLabel('System', { exact: true }).selectOption('linux');
  await page.getByRole('button', { name: 'Add device' }).click();
  const laptop = page.locator('[data-device="Laptop"]');
  await laptop.getByRole('button', { name: 'Save answers' }).click();
  await laptop.getByRole('button', { name: 'Connect the agent' }).click();
  const code = (await laptop.getByTestId('checkin-code').textContent())!.trim();
  const dir = mkdtempSync(join(tmpdir(), 'hirz-posture-'));
  writeFileSync(join(dir, 'code.txt'), code);
  const env = { ...process.env, HIRZ_POSTURE_STATE: join(dir, 'posture.json') };
  await exec(
    agentBin,
    ['posture', 'enroll', '--server', server.url, '--code-file', join(dir, 'code.txt'), '--allow-http'],
    { env },
  );
  const { stdout } = await exec(agentBin, ['posture', 'run'], { env });
  expect(stdout).toContain('Check-in sent');
  await page.reload();
  await expect(laptop.locator('[data-checkin-status="enrolled"]')).toContainText('Last check-in');
  await expect(laptop.getByText('read by the agent').first()).toBeVisible();

  // Connected apps (ADR 0032): a Google account makes its review due; marking it reviewed clears it.
  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  await page.getByPlaceholder('example.com').fill('google.com');
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  await expect(page.locator('[data-account="google.com"]')).toBeVisible();
  await page.getByRole('link', { name: 'Connected apps', exact: true }).click();
  const google = page.locator('[data-platform="google"]');
  await expect(google.getByText('Review due')).toBeVisible();
  await expect(google.getByRole('link', { name: /Third-party apps/ })).toHaveAttribute(
    'href',
    'https://myaccount.google.com/connections',
  );
  await google.getByLabel('Removed (optional)').fill('2');
  await google.getByRole('button', { name: 'Mark reviewed' }).click();
  await expect(google.getByText(/2 removed/)).toBeVisible();
  await expect(google.getByText('Review due')).toHaveCount(0);

  // The admin's self-hosted services page (ADR 0031): not configured in this test.
  await page.getByRole('link', { name: 'Self-hosted services', exact: true }).click();
  await expect(page.getByText(/HIRZ_DOCKER_PROXY_URL/)).toBeVisible();
  expect(violations).toEqual([]);
});
