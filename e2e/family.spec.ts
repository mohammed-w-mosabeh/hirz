import { expect, test, type Browser, type Page } from '@playwright/test';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

let server: Server;
test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async () => {
  await server.stop();
});

async function setupAdmin(page: Page) {
  await addVirtualAuthenticator(page);
  await page.goto(`${server.url}/setup`);
  await page.getByRole('radio', { name: 'English' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Setup code').fill(SETUP_CODE);
  await page.getByLabel('Your name').fill('Mona');
  await page.getByLabel('Username').fill('mona');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Create passkey' }).click();
  await expect(page.getByText('Passkey created.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  const key = (await page.getByTestId('master-key').textContent())!.trim();
  await page.getByLabel(/Type the last 6 characters/).fill(key.slice(-6));
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Mona' })).toBeVisible();
}

test('household admin invites a member who joins in Arabic with a passkey (ADR 0019)', async ({
  page,
  browser,
}) => {
  const violations = watchViolations(page);
  await setupAdmin(page);

  await page.getByRole('link', { name: 'Family' }).click();
  await page.getByLabel('Household name').fill('Our home');
  await page.getByRole('button', { name: 'Create household' }).click();
  await expect(page.getByRole('heading', { name: 'Our home' })).toBeVisible();

  await page.getByLabel('Their name (optional)').fill('Omar');
  await page.getByRole('button', { name: 'Create invite link' }).click();
  const link = (await page.getByTestId('invite-link').textContent())!.trim();
  expect(link).toMatch(new RegExp(`^${server.url}/join/[A-Za-z0-9_-]{43}$`));

  // The invitee, in a separate browser profile.
  const ctx = await browser.newContext();
  const invitee = await ctx.newPage();
  const inviteeViolations = watchViolations(invitee);
  await addVirtualAuthenticator(invitee);
  await invitee.goto(link);
  await expect(invitee.getByTestId('invite-preview')).toContainText('Our home');
  await invitee.getByRole('radio', { name: 'العربية' }).click();
  await expect(invitee.locator('html')).toHaveAttribute('dir', 'rtl');
  await invitee.getByRole('button', { name: 'متابعة' }).click();
  await expect(invitee.getByLabel('اسمك')).toHaveValue('Omar'); // name hint prefilled
  await invitee.getByLabel('اسم المستخدم').fill('omar');
  await invitee.getByRole('button', { name: 'متابعة' }).click();
  await invitee.getByRole('button', { name: 'إنشاء مفتاح مرور' }).click();
  await expect(invitee.getByText('تم إنشاء مفتاح المرور.')).toBeVisible();
  await invitee.getByRole('button', { name: 'متابعة' }).click();
  await expect(invitee).toHaveURL(/\/family$/);
  await expect(invitee.getByRole('heading', { name: 'Our home' })).toBeVisible();
  await expect(invitee.getByText('ما يراه مشرفو المنزل')).toBeVisible();
  // Members don't see the household score or other members' scores.
  await expect(invitee.getByTestId('household-score')).toHaveCount(0);
  await expect(invitee.getByTestId('member-score')).toHaveCount(0);

  // The link is spent.
  const again = await ctx.newPage();
  await again.goto(link);
  await expect(again.getByText(/رابط الدعوة هذا غير صالح/)).toBeVisible();
  await ctx.close();

  // The admin sees the member, their score and a summary without details.
  await page.reload();
  const row = page.locator('li', { hasText: 'Omar' });
  await expect(row.getByLabel('Role of Omar')).toHaveValue('member');
  await expect(row.getByTestId('member-score')).toBeVisible();
  await row.getByRole('button', { name: 'View summary' }).click();
  await expect(page.getByTestId('member-summary')).toContainText(
    'Summary view: this member keeps details private.',
  );

  // Audit log records the household events.
  await page.getByRole('link', { name: 'Audit log' }).click();
  for (const action of [
    'household.created',
    'household.invite_created',
    'household.invite_accepted',
    'household.summary_viewed',
  ])
    await expect(page.locator(`tr[data-action="${action}"]`).first()).toBeVisible();

  expect(violations).toEqual([]);
  expect(inviteeViolations).toEqual([]);
});

/** Accept an invite as a new English-speaking user with a passkey; returns the invitee page. */
async function joinAs(browser: Browser, link: string, handle: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await addVirtualAuthenticator(page);
  await page.goto(link);
  await page.getByRole('radio', { name: 'English' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Your name').fill(handle);
  await page.getByLabel('Username').fill(handle);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Create passkey' }).click();
  await expect(page.getByText('Passkey created.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/family$/);
  return page;
}

async function importChromium(page: Page) {
  await page.getByLabel('Export file').setInputFiles('packages/importers/fixtures/chromium.csv');
  await page.getByRole('button', { name: 'Analyse in this browser' }).click();
  await page.getByRole('button', { name: 'Save results' }).click();
  await expect(page.getByText('3 entries analysed and saved.')).toBeVisible();
}

test('household key is shared through browsers and cross-member reuse is found (ADR 0019)', async ({
  page,
  browser,
}) => {
  const violations = watchViolations(page);
  await setupAdmin(page);
  await page.goto(`${server.url}/family`);
  await page.getByLabel('Household name').fill('Our home');
  await page.getByRole('button', { name: 'Create household' }).click();
  await page.getByRole('button', { name: 'Create invite link' }).click();
  const link = (await page.getByTestId('invite-link').textContent())!.trim();

  // The member unlocks first: their public key is published, and they wait for the key.
  const member = await joinAs(browser, link, 'omar');
  const memberViolations = watchViolations(member);
  await member.goto(`${server.url}/passwords`);
  await member.getByRole('button', { name: 'Create with my passkey' }).click();
  await expect(member.getByTestId('household-key-status')).toContainText('Waiting for a household admin');

  // The admin unlocks: creates the HRK, seals it to the member, imports.
  await page.goto(`${server.url}/passwords`);
  await page.getByRole('button', { name: 'Create with my passkey' }).click();
  await expect(page.getByTestId('household-key-status')).toContainText(
    'Shared the household key with 1 member.',
  );
  await importChromium(page);

  // The member unlocks again, now holding the key, and imports the same passwords.
  await member.reload();
  await member.getByRole('button', { name: 'Unlock with passkey' }).click();
  await expect(member.getByTestId('household-key-status')).toContainText('You hold the household key.');
  await importChromium(member);
  await member.goto(`${server.url}/findings`);
  await expect(member.getByText(/same password as another household member/).first()).toBeVisible();

  // Both see each other's key fingerprint on the Family page.
  await member.goto(`${server.url}/family`);
  await expect(member.getByTestId('household-keys')).toContainText('You hold the household key.');
  const memberPrint = (await member.getByTestId('my-fingerprint').locator('code').textContent())!;
  await page.goto(`${server.url}/family`);
  await expect(page.getByTestId('household-keys')).toContainText(memberPrint);

  // Shared household accounts: the admin adds the router for the member; the member sees it.
  const sharedCard = page.getByTestId('shared-accounts');
  await sharedCard.getByLabel('Website or service').fill('router.example');
  await sharedCard.getByLabel('Name (optional)').fill('Home router');
  await sharedCard.getByLabel('Owner', { exact: true }).selectOption({ label: 'omar' });
  await sharedCard.getByRole('button', { name: 'Add shared account' }).click();
  await expect(sharedCard.getByLabel('Owner of Home router')).toHaveValue(/.+/);
  await member.reload();
  await expect(member.getByTestId('shared-accounts')).toContainText('Home router');
  await expect(member.getByTestId('shared-accounts')).toContainText('No 2FA');

  expect(violations).toEqual([]);
  expect(memberViolations).toEqual([]);
});

test('assist session: the member allows it, the admin ticks a checklist item for them (ADR 0041)', async ({
  page,
  browser,
}) => {
  const violations = watchViolations(page);
  await setupAdmin(page);
  await page.getByRole('link', { name: 'Family' }).click();
  await page.getByLabel('Household name').fill('Our home');
  await page.getByRole('button', { name: 'Create household' }).click();
  await page.getByRole('button', { name: 'Create invite link' }).click();
  const link = (await page.getByTestId('invite-link').textContent())!.trim();
  const gran = await joinAs(browser, link, 'gran');
  const granViolations = watchViolations(gran);

  await page.reload();
  const row = page.locator('li', { hasText: 'gran' });
  await row.getByRole('button', { name: 'Help with their checklist' }).click();
  await expect(row.getByTestId('assist-waiting')).toContainText('Waiting for gran');

  // The member sees the request on any page and allows it.
  await gran.getByRole('link', { name: 'Dashboard' }).click();
  await gran.reload();
  const banner = gran.getByTestId('assist-banner');
  await expect(banner).toContainText('would like to help you');
  await expect(banner).toContainText('won’t see your accounts, passwords');
  await banner.getByRole('button', { name: 'Allow for 2 hours' }).click();
  await expect(banner).toContainText('is helping you with your checklist');

  // The admin works through the list.
  await page.reload();
  const panel = page.getByTestId('assist-panel');
  await expect(panel).toContainText('You’re helping gran');
  const first = panel.locator('[data-assist-item]').first();
  const key = (await first.getAttribute('data-assist-item'))!;
  await first.getByRole('checkbox').check();
  await expect(panel.locator(`[data-assist-item="${key}"]`)).toHaveCount(0);

  // It's done in the member's own checklist; the member ends the session.
  await gran.getByRole('link', { name: 'Checklist' }).click();
  await expect(gran.locator(`[data-item="${key}"]`)).toHaveAttribute('data-state', 'done');
  await gran.getByTestId('assist-banner').getByRole('button', { name: 'End' }).click();
  await expect(gran.getByTestId('assist-banner')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('assist-panel')).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Help with their checklist' })).toBeVisible();
  expect(violations).toEqual([]);
  expect(granViolations).toEqual([]);
});
