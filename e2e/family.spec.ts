import { expect, test, type Page } from '@playwright/test';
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
