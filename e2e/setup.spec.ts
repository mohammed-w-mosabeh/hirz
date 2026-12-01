import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { generate } from 'otplib';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

/** Everything the page sends (URLs + bodies), to prove no vault plaintext leaves the browser. */
function recordRequests(page: Page): string[] {
  const out: string[] = [];
  page.on('request', (r) => out.push(`${r.method()} ${r.url()}\n${r.postData() ?? ''}`));
  return out;
}
const FIXTURES = 'packages/importers/fixtures';
/** Passwords and usernames from a fixture CSV (columns given by name). */
function fixtureSecrets(file: string, cols: string[]): string[] {
  const [head, ...rows] = readFileSync(`${FIXTURES}/${file}`, 'utf8').trim().split('\n');
  const idx = cols.map((c) => head!.replace(/"/g, '').split(',').indexOf(c));
  return rows
    .flatMap((r) => idx.map((i) => r.replace(/"/g, '').split(',')[i]!))
    .filter((v) => v && v.length >= 6);
}

let server: Server;
test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async () => {
  await server.stop();
});

test('Arabic setup with a passkey, survives restart, audit log records it (Phase 0 done-when)', async ({
  page,
}) => {
  const violations = watchViolations(page);
  await addVirtualAuthenticator(page);
  await page.goto(server.url);
  await expect(page).toHaveURL(/\/setup$/);

  // Step 1: language → Arabic, RTL.
  await page.getByRole('radio', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await page.getByRole('button', { name: 'متابعة' }).click();

  // Step 2: admin account.
  await page.getByLabel('رمز الإعداد').fill(SETUP_CODE);
  await page.getByLabel('اسمك').fill('محمد');
  await page.getByLabel('اسم المستخدم').fill('mohammed');
  await page.getByRole('button', { name: 'متابعة' }).click();

  // Step 3: passkey (virtual authenticator with PRF).
  await page.getByRole('button', { name: 'إنشاء مفتاح مرور' }).click();
  await expect(page.getByText('تم إنشاء مفتاح المرور.')).toBeVisible();
  await expect(page.getByText(/يدعم مفتاح المرور لديك مفاتيح التحليل الخاصة/)).toBeVisible();
  await page.getByRole('button', { name: 'متابعة' }).click();

  // Step 4: master key backup.
  const key = (await page.getByTestId('master-key').textContent())!.trim();
  expect(key.length).toBeGreaterThan(40);
  await page.getByLabel('اكتب آخر 6 أحرف من المفتاح لتأكيد أنك حفظته').fill(key.slice(-6));
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'إنهاء الإعداد' }).click();

  await expect(page.getByRole('heading', { name: 'أهلًا، محمد' })).toBeVisible();

  // Restart the server: data and the session survive; then sign out and back in with the passkey.
  await server.restart();
  await page.goto(`${server.url}/settings`);
  await expect(page.getByRole('heading', { name: 'الإعدادات' })).toBeVisible();
  await expect(page.getByText('مدعومة')).toBeVisible(); // PRF recorded on the passkey
  await page.getByRole('button', { name: 'تسجيل الخروج' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('button', { name: 'الدخول بمفتاح مرور' }).click();
  await expect(page.getByRole('heading', { name: 'أهلًا، محمد' })).toBeVisible();

  // Audit log shows the setup + sign-in, chain verified.
  await page.getByRole('link', { name: 'سجل التدقيق' }).click();
  await expect(page.getByTestId('chain-status')).toContainText('تم التحقق من السلسلة');
  for (const action of [
    'setup.admin_created',
    'auth.passkey_added',
    'setup.master_key_backup_confirmed',
    'setup.complete',
    'auth.logout',
    'auth.login',
  ]) {
    await expect(page.locator(`tr[data-action="${action}"]`).first()).toBeVisible();
  }

  // Privacy page (Phase 1.1) renders in Arabic with everything off by default.
  await page.getByRole('link', { name: 'الخصوصية والخدمات الخارجية', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'الخصوصية والخدمات الخارجية' })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'XposedOrNot' })).not.toBeChecked();

  // Identities (Phase 1.2): add an email; with every provider off nothing leaves the server.
  await page.getByRole('link', { name: 'الهويات والتسريبات' }).click();
  await expect(page.getByText(/لم تُفعَّل أي خدمة لفحص التسريبات/)).toBeVisible();
  await page.getByLabel('عنوان البريد الإلكتروني').fill('person@example.test');
  await page.getByRole('button', { name: 'إضافة' }).click();
  await expect(page.getByText('person@example.test')).toBeVisible();
  await expect(page.getByText('لم يُعثر على تسريبات لعناوين بريدك.')).toBeVisible();

  // Zero-knowledge import (Phase 1.3) with the passkey's PRF as the unlock method.
  const sent = recordRequests(page);
  await page.getByRole('link', { name: 'كلمات المرور' }).click();
  await page.getByRole('button', { name: 'أنشئه بمفتاح المرور' }).click();
  await page.getByLabel('ملف التصدير').setInputFiles(`${FIXTURES}/firefox.csv`);
  await page.getByRole('button', { name: 'حلّل في هذا المتصفح' }).click();
  await expect(page.getByTestId('import-preview')).toContainText('Firefox');
  await page.getByRole('button', { name: 'حفظ النتائج' }).click();
  await expect(page.getByTestId('vault-overview')).toBeVisible();
  const leaked = fixtureSecrets('firefox.csv', ['username', 'password']).filter((v) =>
    sent.some((r) => r.includes(v)),
  );
  expect(leaked).toEqual([]);
  expect(sent.some((r) => r.includes('/api/v1/imports'))).toBe(true);

  // Accounts (Phase 1.4) render right-to-left from the imported logins.
  await page.getByRole('link', { name: 'الحسابات', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'الحسابات', exact: true })).toBeVisible();
  await expect(page.locator('[data-account]').first()).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  if (process.env.HIRZ_E2E_SCREENSHOTS)
    await page.screenshot({ path: 'test-results/accounts-ar.png', fullPage: true });
  await page.getByRole('link', { name: 'لوحة المعلومات' }).click();
  await expect(page.getByTestId('score-total')).toContainText('من 100');
  if (process.env.HIRZ_E2E_SCREENSHOTS)
    await page.screenshot({ path: 'test-results/dashboard-ar.png', fullPage: true });
  await page.getByRole('link', { name: 'قائمة التحقق', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'قائمة التحقق الأمنية' })).toBeVisible();
  if (process.env.HIRZ_E2E_SCREENSHOTS)
    await page.screenshot({ path: 'test-results/checklist-ar.png', fullPage: false });
  await page.getByRole('link', { name: 'الإشعارات', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'الإشعارات', exact: true })).toBeVisible();
  if (process.env.HIRZ_E2E_SCREENSHOTS)
    await page.screenshot({ path: 'test-results/notifications-ar.png', fullPage: false });
  await page.getByRole('link', { name: 'بياناتك', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'بياناتك', exact: true })).toBeVisible();
  if (process.env.HIRZ_E2E_SCREENSHOTS)
    await page.screenshot({ path: 'test-results/data-ar.png', fullPage: false });
  expect(violations).toEqual([]);
});

test('English setup with password + TOTP fallback, then sign in', async ({ page }) => {
  const violations = watchViolations(page);
  await page.goto(`${server.url}/setup`);
  await page.getByRole('radio', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Setup code').fill(SETUP_CODE);
  await page.getByLabel('Your name').fill('Sam');
  await page.getByLabel('Username').fill('sam');
  await page.getByRole('button', { name: 'Continue' }).click();

  await page.getByRole('radio', { name: /Password \+ authenticator app/ }).click();
  await page.getByLabel('Password').fill('correct horse battery staple');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('img', { name: /Scan this QR code/ })).toBeVisible();
  const secret = (await page.locator('code').first().textContent())!.trim();
  await page.getByRole('textbox', { name: '6-digit code' }).fill(await generate({ secret }));
  await page.getByRole('button', { name: 'Continue' }).click();

  const key = (await page.getByTestId('master-key').textContent())!.trim();
  await page.getByLabel(/Type the last 6 characters/).fill(key.slice(-6));
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Sam' })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('button', { name: 'Use password + authenticator app' }).click();
  await page.getByLabel('Username').fill('sam');
  await page.getByLabel('Password').fill('correct horse battery staple');
  await page
    .getByLabel('Authenticator code')
    .fill(await generate({ secret, epoch: Math.floor(Date.now() / 1000) + 30 }));
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Sam' })).toBeVisible();

  // Privacy page: providers start off; the admin turns one on and completes the review step.
  await page.getByRole('link', { name: 'Privacy & providers', exact: true }).click();
  const xon = page.getByRole('switch', { name: 'XposedOrNot' });
  await expect(xon).not.toBeChecked();
  await expect(page.getByRole('switch', { name: /email search/ })).toBeDisabled(); // needs an API key
  await xon.click(); // controlled switch: state updates after the server confirms
  await expect(xon).toBeChecked();
  await page.getByRole('button', { name: "I've reviewed the providers" }).click();
  await expect(page.getByText('Choose your providers')).toBeHidden();
  await page.reload();
  await expect(page.getByRole('switch', { name: 'XposedOrNot' })).toBeChecked();

  // Zero-knowledge import with an analysis passphrase (Argon2id in WASM under the production CSP).
  const sent = recordRequests(page);
  await page.getByRole('link', { name: 'Passwords' }).click();
  await page.getByLabel('Analysis passphrase').fill('a long analysis passphrase');
  await page.getByLabel('Repeat passphrase').fill('a long analysis passphrase');
  await page.getByRole('button', { name: 'Create with passphrase' }).click();
  await page.getByLabel('Export file').setInputFiles(`${FIXTURES}/chromium.csv`);
  await page.getByRole('button', { name: 'Analyse in this browser' }).click();
  const preview = page.getByTestId('import-preview');
  await expect(preview).toContainText('3 entries');
  await expect(preview).toContainText('Breach check skipped');
  await page.getByRole('button', { name: 'Save results' }).click();
  await expect(page.getByText('3 entries analysed and saved.')).toBeVisible();
  await expect(page.getByTestId('vault-overview')).toContainText('Weak');
  // Lock, then a wrong passphrase is refused and the right one unlocks.
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.getByLabel('Analysis passphrase').fill('wrong passphrase!!');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByText("That passkey or passphrase doesn't unlock your analysis key.")).toBeVisible();
  await page.getByLabel('Analysis passphrase').fill('a long analysis passphrase');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByLabel('Export file')).toBeVisible();
  // An unrecognised CSV opens the column mapper (ADR 0021); analyse, then cancel without saving.
  await page.getByLabel('Export file').setInputFiles(`${FIXTURES}/generic.csv`);
  await page.getByRole('button', { name: 'Analyse in this browser' }).click();
  const mapper = page.getByTestId('column-mapper');
  await expect(mapper).toContainText("isn't a format Hirz recognises");
  await expect(mapper).toContainText('counted 3 rows');
  await expect(mapper.getByLabel('Password *')).toHaveValue('secret');
  await mapper.getByLabel('Website address *').selectOption('web address');
  await page.getByRole('button', { name: 'Analyse in this browser' }).click();
  await expect(preview).toContainText('Other (CSV with column mapping)');
  await expect(preview).toContainText('2 entries');
  await preview.getByRole('button', { name: 'Cancel' }).click();
  // Re-importing the same export shows a diff against the vault before it (ADR 0021).
  await page.getByLabel('Password manager').selectOption('');
  await page.getByLabel('Export file').setInputFiles(`${FIXTURES}/chromium.csv`);
  await page.getByRole('button', { name: 'Analyse in this browser' }).click();
  await page.getByRole('button', { name: 'Save results' }).click();
  const diff = page.getByTestId('import-diff');
  await expect(diff).toContainText('Since your last import');
  await expect(diff).toContainText('No change in breached, weak, reused or non-HTTPS passwords.');
  await expect(page.getByText('0 fixed, 0 new problems')).toBeVisible();
  const leaked = fixtureSecrets('chromium.csv', ['username', 'password']).filter((v) =>
    sent.some((r) => r.includes(v)),
  );
  expect(leaked).toEqual([]);
  expect(sent.some((r) => r.includes('a long analysis passphrase'))).toBe(false);
  expect(sent.some((r) => r.includes('Fixture-Bank-Pw-2') || r.includes('alice@example.com'))).toBe(false);

  // Account inventory (Phase 1 step 4): imports become accounts; SMS on one phone shows up as a SPOF.
  await page.getByRole('link', { name: 'Identities & breaches' }).click();
  await page.getByLabel('Type').selectOption('phone');
  await page.getByLabel('Phone number').fill('+44 7700 900123');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('+447700900123')).toBeVisible();
  await page.getByRole('link', { name: 'Accounts' }).click();
  await expect(page.getByRole('heading', { name: 'All accounts (3)' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit example.com' }).click();
  const editor = page.getByRole('form', { name: 'example.com' });
  await editor.getByLabel('Importance').selectOption('critical');
  await editor.getByLabel('SMS code').check();
  await editor.getByLabel('Phone number that receives the SMS').selectOption({ label: '+447700900123' });
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Critical accounts' })).toBeVisible();
  const spof = page.getByRole('region', { name: '+447700900123' });
  await expect(spof).toContainText('example.com');
  await expect(spof).toContainText('Phone is the only way in');
  await spof.getByRole('checkbox').click(); // controlled: updates after the server confirms
  await expect(spof.getByRole('checkbox')).toBeChecked();
  // Security key inventory (ADR 0022): enrolling one key makes the account phishing-resistant.
  const keysCard = page.locator('[aria-labelledby="keys-heading"]');
  await keysCard.getByLabel('Name').fill('Blue key');
  await keysCard.getByLabel('Model or app').fill('YubiKey 5C NFC');
  await keysCard.getByLabel('Where it is kept').fill('Desk drawer');
  await keysCard.getByRole('button', { name: 'Add key' }).click();
  const keyRow = keysCard.getByTestId('security-key');
  await expect(keyRow).toContainText('Kept at: Desk drawer');
  await keyRow.locator('summary').click();
  await keyRow.getByRole('checkbox', { name: /example\.com/ }).check();
  await keyRow.getByRole('button', { name: 'Save' }).click();
  await expect(keyRow).toContainText('Enrolled on 1 account: example.com');
  await expect(
    page.locator('[aria-labelledby="critical-heading"] li li', { hasText: 'Phishing-resistant' }),
  ).toContainText('— done');
  // Recovery fire drill (ADR 0022): the key makes example.com drillable, due now.
  const drill = page.locator('[data-drill="example.com"]');
  await expect(drill).toContainText('Due since');
  await drill.getByRole('button', { name: 'Start drill' }).click();
  const drillForm = page.getByRole('form', { name: 'Drill for example.com' });
  await expect(drillForm).toContainText('Keys: Blue key');
  await drillForm.getByRole('radio', { name: 'Yes, checked' }).check();
  await drillForm.getByRole('button', { name: 'Save results' }).click();
  await expect(page.getByText('No drills due. Nice.')).toBeVisible();
  await expect(page.locator('[aria-labelledby="drills-heading"]')).toContainText('passed');

  // Score, explanation and weekly plan (Phase 1 step 5).
  await page.getByRole('link', { name: 'Dashboard' }).click();
  await expect(page.getByTestId('score-total')).toContainText('out of 100');
  await page.getByText('Why this score?').click();
  await expect(page.getByText('Every point comes from a finding.', { exact: false })).toBeVisible();
  const firstTask = page.locator('[data-task][data-status="open"]').first();
  await expect(firstTask).toBeVisible();
  expect(await page.locator('[data-task]').count()).toBeLessThanOrEqual(5);
  await firstTask.getByRole('checkbox', { name: 'Mark as done' }).click();
  await expect(page.locator('[data-task][data-status="done"]')).toHaveCount(1);
  await expect(page.getByTestId('streak')).toContainText('1 week streak');
  await page.getByRole('link', { name: 'Findings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Findings', exact: true })).toBeVisible();
  await expect(page.locator('[data-finding]').first()).toBeVisible();

  // Checklist and threat profiles (Phase 1 step 6).
  await page.getByRole('link', { name: 'Checklist', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Security checklist' })).toBeVisible();
  await expect(page.locator('[data-item="firewall"]')).toHaveCount(0); // Recommended: not Everyday
  await page.getByRole('radio', { name: /Elevated/ }).click(); // controlled: updates after the server confirms
  await expect(page.getByRole('radio', { name: /Elevated/ })).toBeChecked();
  await expect(page.locator('[data-item="firewall"]')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Change your router’s admin password' }).click();
  await expect(page.locator('[data-item="router_password"]')).toHaveAttribute('data-state', 'done');
  // The vault import already ticked "Use a password manager".
  await expect(page.locator('[data-item="password_manager"]')).toContainText('Detected by Hirz');
  // Custom profile (ADR 0037): a pillar multiplier and a per-item override.
  await page.getByText('Adjust this profile').click();
  await page.getByLabel('Weight for Devices').selectOption('3');
  await expect(page.getByTestId('custom-profile')).toContainText('Customised');
  const sm = page.locator('[data-item="firewall"]');
  await sm.getByText('Adjust', { exact: true }).click();
  await sm.getByRole('checkbox', { name: /is part of my profile/ }).click();
  await expect(page.locator('[data-item="firewall"]')).toHaveCount(0); // hidden: no longer in the profile
  await page.getByRole('button', { name: 'Reset to the plain profile' }).click();
  await expect(page.locator('[data-item="firewall"]')).toBeVisible();
  await expect(page.getByTestId('custom-profile')).not.toContainText('Customised');

  // Notifications (Phase 1 step 7): unavailable until an admin enables a channel type.
  await page.getByRole('link', { name: 'Notifications', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
  await expect(page.getByText('No notification channel is turned on yet.', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Privacy & providers', exact: true }).first().click();
  // Providers whose terms Hirz couldn't verify say so (ADR 0023); the stealer-log one needs the HIBP key.
  await expect(page.getByTestId('terms-unverified-hudson_rock')).toBeVisible();
  await expect(page.getByTestId('terms-unverified-hibp_stealer')).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'Have I Been Pwned — stealer logs' })).toBeDisabled();
  await page.getByRole('link', { name: 'Domain breaches', exact: true }).click();
  await expect(page.getByText('Turn on “Have I Been Pwned — domain search”', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Privacy & providers', exact: true }).first().click();
  const ntfySwitch = page.getByRole('switch', { name: 'ntfy' });
  await ntfySwitch.click();
  await expect(ntfySwitch).toBeChecked();
  await page.getByRole('link', { name: 'Notifications', exact: true }).click();
  await page.getByLabel('Topic').fill('hirz_e2e_topic');
  await page.getByRole('button', { name: 'Add channel' }).click();
  await expect(page.locator('[data-channel="ntfy"]')).toContainText('ntfy.sh/hirz_e2e_topic');

  // Self-audit and data export (Phase 1 step 8).
  await page.getByRole('link', { name: 'Self-audit', exact: true }).click();
  await expect(page.locator('[data-check="tls"]')).toHaveAttribute('data-status', 'warn'); // http://localhost
  await expect(page.locator('[data-check="master_key_backup"]')).toHaveAttribute('data-status', 'ok');
  await expect(page.locator('[data-check="backups"]')).toHaveAttribute('data-status', 'fail');
  await page.getByRole('link', { name: 'Your data', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download export' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^hirz-export-\d{4}-\d{2}-\d{2}\.json$/);
  const exported = JSON.parse(readFileSync((await file.path())!, 'utf8'));
  expect(exported.format).toBe('hirz-export-v1');
  expect(exported.accounts.length).toBeGreaterThan(0);
  expect(JSON.stringify(exported)).not.toContain('correct horse battery staple');
  expect(violations).toEqual([]);
});

test('production pages carry strict security headers', async ({ request }) => {
  const res = await request.get(server.url);
  const csp = res.headers()['content-security-policy']!;
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain('unsafe-inline');
  expect(res.headers()['cross-origin-opener-policy']).toBe('same-origin');
  const manifest = await request.get(`${server.url}/manifest.webmanifest`);
  expect(manifest.ok()).toBe(true);
});
