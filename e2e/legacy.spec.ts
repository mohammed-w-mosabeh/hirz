import { createServer, type Server as NetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

/** Digital legacy (ADR 0039): add and verify a trusted contact, then turn the switch on. */

/** Minimal SMTP sink: accepts everything and keeps each message's raw DATA. */
function smtpSink(): Promise<{ port: number; mails: string[]; close: () => void }> {
  const mails: string[] = [];
  const srv: NetServer = createServer((sock) => {
    let buf = '';
    let data = false;
    sock.write('220 sink\r\n');
    sock.on('data', (d) => {
      buf += String(d);
      for (;;) {
        if (data) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          mails.push(buf.slice(0, end));
          buf = buf.slice(end + 5);
          data = false;
          sock.write('250 ok\r\n');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl).toUpperCase();
        buf = buf.slice(nl + 2);
        if (line.startsWith('EHLO')) sock.write('250 sink\r\n');
        else if (line.startsWith('DATA')) {
          data = true;
          sock.write('354 go\r\n');
        } else if (line.startsWith('QUIT')) sock.end('221 bye\r\n');
        else sock.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) =>
    srv.listen(0, '127.0.0.1', () =>
      resolve({ port: (srv.address() as AddressInfo).port, mails, close: () => srv.close() }),
    ),
  );
}

let server: Server;
let smtp: Awaited<ReturnType<typeof smtpSink>>;
test.beforeEach(async () => {
  smtp = await smtpSink();
  server = await startServer(undefined, {
    HIRZ_SMTP_HOST: '127.0.0.1',
    HIRZ_SMTP_PORT: String(smtp.port),
    HIRZ_SMTP_SECURE: 'none',
    HIRZ_SMTP_FROM: 'hirz@example.test',
  });
});
test.afterEach(async () => {
  await server.stop();
  smtp.close();
});

test('legacy: verify a contact by code, then arm the switch', async ({ page }) => {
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

  // Everything that blocks it is listed, and "Turn on" is disabled.
  await page.getByRole('link', { name: 'Legacy', exact: true }).click();
  const sw = page.getByTestId('legacy-switch');
  await expect(sw).toContainText('Email is turned off on the Privacy page.');
  await expect(sw).toContainText('Add a trusted contact');
  await expect(sw).toContainText('Add a notification channel');
  await expect(sw.getByRole('button', { name: 'Turn on' })).toBeDisabled();

  // Admin turns on email and ntfy; the user adds a channel.
  await page.getByRole('link', { name: 'Privacy & providers', exact: true }).click();
  for (const name of ['Email (SMTP)', 'ntfy']) {
    const s = page.getByRole('switch', { name, exact: true });
    await s.click();
    await expect(s).toBeChecked();
  }
  await page.getByRole('link', { name: 'Notifications', exact: true }).click();
  await page.getByLabel('Topic').fill('hirz_e2e_topic');
  await page.getByRole('button', { name: 'Add channel' }).click();
  await expect(page.locator('[data-channel="ntfy"]')).toBeVisible();

  // Add a contact: they get a code by email and read it back.
  await page.getByRole('link', { name: 'Legacy', exact: true }).click();
  const contacts = page.getByTestId('legacy-contacts');
  await contacts.getByLabel('Name', { exact: true }).fill('Sam');
  await contacts.getByLabel('Email', { exact: true }).fill('sam@example-mail.test');
  await contacts.getByRole('button', { name: 'Add and send code' }).click();
  await expect(contacts).toContainText('Waiting for the code');
  await expect.poll(() => smtp.mails.length).toBe(1);
  const raw = smtp.mails[0]!.replace(/=\r\n/g, '');
  expect(raw).toContain('sam@example-mail.test');
  const code = /([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})/.exec(raw.split('\r\n\r\n').slice(1).join('\n'))![1]!;

  await contacts.getByLabel('Code', { exact: true }).fill('AAAA-AAAA');
  await contacts.getByRole('button', { name: 'Verify' }).click();
  await expect(contacts).toContainText('That code isn’t right.');
  await contacts.getByLabel('Code', { exact: true }).fill(code);
  await contacts.getByRole('button', { name: 'Verify' }).click();
  await expect(contacts).toContainText('Verified');

  // Now it can be armed; the warning schedule is shown.
  await sw.getByLabel('Note for your contacts (optional)').fill('The safe code is with Mum.');
  await sw.getByRole('button', { name: 'Save' }).click();
  await expect(sw).toContainText('Saved.');
  await sw.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByTestId('legacy-status')).toHaveText('On');
  await expect(sw).toContainText('14 days before');
  await expect(sw).toContainText('1 day before');
  await page.reload();
  await expect(page.getByTestId('legacy-status')).toHaveText('On');
  await expect(sw.getByLabel('Note for your contacts (optional)')).toHaveValue('The safe code is with Mum.');
  expect(violations).toEqual([]);
});
