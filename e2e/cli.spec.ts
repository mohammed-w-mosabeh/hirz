import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

const exec = promisify(execFile);
const FIXTURE = resolve('packages/importers/fixtures/bitwarden.json');

let server: Server;
test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async () => {
  await server.stop();
});

/** Records every request body the page sends. */
function recordRequests(page: Page): string[] {
  const out: string[] = [];
  page.on('request', (r) => out.push(`${r.url()}\n${r.postData() ?? ''}`));
  return out;
}

test('CLI device enrolled from the browser syncs Bitwarden and findings appear (ADR 0020, Phase 2 done-when)', async ({
  page,
}) => {
  const violations = watchViolations(page);
  const sent = recordRequests(page);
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

  // Unlock vault analysis with the passkey (PRF), then enrol a device: the code carries the device key.
  await page.getByRole('link', { name: 'Passwords' }).click();
  await page.getByRole('button', { name: 'Create with my passkey' }).click();
  await page.getByRole('link', { name: 'Command line' }).click();
  await page.getByLabel('Device name').fill('Laptop');
  await page.getByRole('button', { name: 'Create enrolment code' }).click();
  const code = (await page.getByTestId('enroll-code').textContent())!.trim();
  expect(code).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
  const deviceKey = code.split('.')[1]!;
  expect(sent.some((r) => r.includes(deviceKey))).toBe(false); // the device key never left the page

  // The real CLI, with a fake `bw` that prints the fixture.
  const dir = mkdtempSync(join(tmpdir(), 'hirz-cli-e2e-'));
  const bw = join(dir, 'bw');
  writeFileSync(
    bw,
    `#!/usr/bin/env node
const a = process.argv.slice(2).join(' ');
if (a === 'status') { console.log(JSON.stringify({ status: 'unlocked' })); process.exit(0); }
if (a === 'export --format json --raw') { process.stdout.write(require('fs').readFileSync(${JSON.stringify(FIXTURE)})); process.exit(0); }
process.exit(9);
`,
  );
  chmodSync(bw, 0o755);
  writeFileSync(join(dir, 'code'), code);
  const env = { ...process.env, HIRZ_DEVICE_FILE: join(dir, 'device.json'), HIRZ_BW_BIN: bw };
  const cli = (...args: string[]) => exec(process.execPath, ['apps/cli/src/main.ts', ...args], { env });
  const login = await cli('login', '--server', server.url, '--code-file', join(dir, 'code'));
  expect(login.stdout).toContain('without a passphrase');
  const sync = await cli('sync', 'bitwarden', '--no-pwned');
  expect(sync.stdout).toMatch(/Imported: \d+ entries/);
  expect(sync.stdout + sync.stderr).not.toContain('Fixture-Reused-Pw1!');

  // The browser sees the CLI import's findings and the device as enrolled with its own key.
  await page.reload();
  await expect(page.getByTestId('cli-device')).toContainText('enrolled · device key');
  await page.getByRole('link', { name: 'Findings' }).click();
  await expect(page.getByText(/password/i).first()).toBeVisible();
  await page.getByRole('link', { name: 'Passwords' }).click();
  await expect(page.getByTestId('vault-overview')).toBeVisible();
  expect(server.logs.join('')).not.toContain('Fixture-Reused-Pw1!');
  expect(violations).toEqual([]);
});
