import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, SETUP_CODE, startServer, watchViolations, type Server } from './server.ts';

/** OIDC sign-in (ADR 0038) through real browser redirects, against a minimal local provider. */

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** Auto-approving provider: whoever arrives at /authorize is "alice". */
function fakeIdp(): Promise<{ issuer: string; close: () => void }> {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const codes = new Map<string, { nonce: string; challenge: string }>();
  let issuer = '';
  const srv: HttpServer = createServer((req, res) => {
    const u = new URL(req.url!, issuer);
    const json = (v: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(v));
    };
    if (u.pathname === '/.well-known/openid-configuration')
      return json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
      });
    if (u.pathname === '/jwks')
      return json({
        keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }],
      });
    if (u.pathname === '/authorize') {
      const code = randomBytes(8).toString('hex');
      codes.set(code, {
        nonce: u.searchParams.get('nonce')!,
        challenge: u.searchParams.get('code_challenge')!,
      });
      const back = new URL(u.searchParams.get('redirect_uri')!);
      back.searchParams.set('code', code);
      back.searchParams.set('state', u.searchParams.get('state')!);
      res.writeHead(302, { location: back.href });
      return res.end();
    }
    if (u.pathname === '/token') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const p = new URLSearchParams(body);
        const c = codes.get(p.get('code') ?? '');
        codes.delete(p.get('code') ?? '');
        const ok =
          c &&
          b64u(
            createHash('sha256')
              .update(p.get('code_verifier') ?? '')
              .digest(),
          ) === c.challenge;
        if (!ok) {
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end('{"error":"invalid_grant"}');
        }
        const now = Math.floor(Date.now() / 1000);
        const head = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' }));
        const payload = b64u(
          JSON.stringify({
            iss: issuer,
            sub: 'alice',
            aud: 'hirz',
            iat: now,
            exp: now + 300,
            auth_time: now,
            nonce: c.nonce,
          }),
        );
        const sig = b64u(sign('sha256', Buffer.from(`${head}.${payload}`), privateKey));
        json({ access_token: 'at', token_type: 'Bearer', id_token: `${head}.${payload}.${sig}` });
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) =>
    srv.listen(0, '127.0.0.1', () => {
      issuer = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
      resolve({ issuer, close: () => srv.close() });
    }),
  );
}

let server: Server;
let idp: { issuer: string; close: () => void };
test.beforeEach(async () => {
  idp = await fakeIdp();
  server = await startServer(undefined, {
    HIRZ_OIDC_ISSUER: idp.issuer,
    HIRZ_OIDC_CLIENT_ID: 'hirz',
    HIRZ_OIDC_CLIENT_SECRET: 'e2e-secret',
    HIRZ_OIDC_NAME: 'Authelia',
  });
});
test.afterEach(async () => {
  await server.stop();
  idp.close();
});

test('oidc: link from Settings, sign out, sign back in with the provider', async ({ page }) => {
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

  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  const sso = page.getByTestId('sso');
  await expect(sso).toContainText('Single sign-on (Authelia)');
  await sso.getByRole('button', { name: 'Link Authelia' }).click();
  await expect(page).toHaveURL(/\/settings\?oidc=linked$/);
  await expect(page.getByTestId('sso')).toContainText('Your Authelia account is linked.');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Sign in with Authelia' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Mona' })).toBeVisible();
  expect(violations).toEqual([]);
});
