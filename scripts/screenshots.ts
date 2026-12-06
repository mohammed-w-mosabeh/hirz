/**
 * README screenshots from demo mode (fake, seeded data). Run after a web build:
 *   pnpm --filter @hirz/web build && node scripts/screenshots.ts
 * Writes docs/images/*.png. Nothing here talks to anything but the local server.
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { startServer } from '../e2e/server.ts';

const OUT = 'docs/images';
const shots: Array<[name: string, path: string, locale?: 'ar', scrollTo?: string]> = [
  ['dashboard', '/'],
  ['findings', '/findings'],
  ['accounts', '/accounts'],
  ['passwords', '/passwords', undefined, 'Password health (all imports, merged)'],
  ['identities', '/identities'],
  ['dashboard-ar', '/', 'ar'],
];

mkdirSync(OUT, { recursive: true });
const server = await startServer(undefined, { HIRZ_DEMO_MODE: 'true' });
const browser = await chromium.launch();
try {
  for (const [name, path, locale, scrollTo] of shots) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
    await page.goto(server.url);
    await page.getByRole('button', { name: 'Explore the demo' }).click();
    await page.getByText('Welcome, Demo').waitFor();
    if (locale === 'ar') {
      await page.getByRole('button', { name: 'Language' }).click();
      await page.locator('html[dir="rtl"]').waitFor();
    }
    if (path !== '/') await page.goto(server.url + path);
    await page.waitForLoadState('networkidle');
    if (scrollTo) {
      await page.getByText(scrollTo).evaluate((el) => {
        el.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -24);
      });
    }
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${OUT}/${name}.png` });
    await page.close();
    process.stdout.write(`${OUT}/${name}.png\n`);
  }
} finally {
  await browser.close();
  await server.stop();
}
