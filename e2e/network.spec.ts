import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

const exec = promisify(execFile);

let server: Server;
let agentBin: string;
test.beforeAll(async () => {
  // The real Go agent (ADR 0024). Build once per run.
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

test('network: consent, the real agent enrols and verifies its signed config, a new device alerts (Phase 2 done-when)', async ({
  page,
}) => {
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

  // Register a network (a range nothing answers on: no real scan happens in this test).
  await page.getByRole('link', { name: 'Network', exact: true }).click();
  await page.getByLabel('Name').fill('Home');
  await page.getByLabel('Address range (CIDR)').fill('192.168.250.0/29');
  await page.getByRole('button', { name: 'Add network' }).click();
  const card = page.locator('[data-network="Home"]');
  await expect(card.getByTestId('consent')).toContainText('192.168.250.0/29');
  await card.getByLabel('Agent name').fill('Pi');
  await card.getByRole('button', { name: 'Add agent' }).click();
  const code = (await page.getByTestId('agent-code').textContent())!.trim();
  expect(code).toMatch(/^hirz_agt_enroll_[A-Za-z0-9_-]{43}$/);

  // The real agent enrols over plain http (allowed explicitly) and, without consent, idles.
  const dir = mkdtempSync(join(tmpdir(), 'hirz-agent-state-'));
  const env = { ...process.env, HIRZ_AGENT_STATE: join(dir, 'agent.json') };
  writeFileSync(join(dir, 'code.txt'), code);
  const enrolled = await exec(
    agentBin,
    ['enroll', '--server', server.url, '--code-file', join(dir, 'code.txt'), '--allow-http'],
    { env },
  );
  expect(enrolled.stdout).toContain('Enrolled');
  const idle = await exec(agentBin, ['run', '--once'], { env });
  expect(idle.stderr).toContain('no consented network');
  await page.reload();
  await expect(card.locator('[data-agent="Pi"]')).toContainText('enrolled, no scan yet');

  await card.getByRole('button', { name: 'I own or manage this network: allow scanning' }).click();
  await expect(card).toContainText('Scanning allowed');

  // Two reports with the agent's own token stand in for scans: the first is the baseline,
  // the second has a new device, which must alert.
  const { token, agentId } = JSON.parse(readFileSync(env.HIRZ_AGENT_STATE, 'utf8')) as {
    token: string;
    agentId: string;
  };
  expect(agentId).toMatch(/^agt_/);
  const networkId = (await (await page.request.get(`${server.url}/api/v1/networks`)).json()).networks[0].id;
  const report = (devices: unknown[]) =>
    fetch(`${server.url}/api/agent/v1/report`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ networkId, startedAt: Date.now() - 500, finishedAt: Date.now(), devices }),
    });
  const router = {
    ip: '192.168.250.1',
    mac: 'aa:bb:cc:00:00:01',
    hostname: 'router.lan',
    openPorts: [53, 80, 443],
  };
  expect((await report([router])).status).toBe(200);
  const second = await (
    await report([router, { ip: '192.168.250.5', mac: 'aa:bb:cc:00:00:05', openPorts: [23] }])
  ).json();
  expect(second).toEqual({ added: 1, dropped: 0, baseline: false });

  await page.reload();
  await expect(card.locator('[data-device="192.168.250.5"]')).toContainText('Not reviewed');
  await expect(card.locator('[data-device="192.168.250.5"]')).toContainText('telnet (23)');
  await card
    .locator('[data-device="192.168.250.1"]')
    .getByRole('button', { name: 'I know this device' })
    .click();
  await expect(card.locator('[data-device="192.168.250.1"]')).toContainText('Trusted');

  // Wi-Fi settings (2.6c): saved on change, and WEP becomes a finding.
  await card.getByLabel('Encryption').selectOption('wep');
  await page.reload();
  await expect(card.getByLabel('Encryption')).toHaveValue('wep');

  // The new device becomes findings (the alert delivery itself is covered by the server tests).
  await page.getByRole('link', { name: 'Findings', exact: true }).click();
  await expect(page.getByText(/192\.168\.250\.5\W*: device not reviewed/)).toBeVisible();
  await expect(page.getByText(/192\.168\.250\.5\W*: risky service open/)).toBeVisible();
  await expect(page.getByText(/192\.168\.250\.1\W*: device not reviewed/)).toHaveCount(0);
  await expect(page.getByText(/Wi-Fi is weakly protected/)).toBeVisible();
  expect(violations).toEqual([]);
});
