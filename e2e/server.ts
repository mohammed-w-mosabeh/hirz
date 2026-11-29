import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CDPSession, Page } from '@playwright/test';

export const SETUP_CODE = 'E2E-SETUP-CODE';
let nextPort = 18100 + Math.floor(Math.random() * 500) * 4;

export interface Server {
  url: string;
  dataDir: string;
  logs: string[];
  stop(): Promise<void>;
  restart(): Promise<void>;
}

/** Start `node apps/server/src/main.ts` on a fresh port/data dir (localhost = secure context). */
export async function startServer(
  dataDir = mkdtempSync(join(tmpdir(), 'hirz-e2e-')),
  env: Record<string, string> = {},
): Promise<Server> {
  const port = nextPort++;
  const url = `http://localhost:${port}`;
  const logs: string[] = [];
  let proc: ChildProcess;
  const launch = async () => {
    proc = spawn(process.execPath, ['apps/server/src/main.ts'], {
      env: {
        ...process.env,
        HIRZ_PUBLIC_URL: url,
        HIRZ_PORT: String(port),
        HIRZ_HOST: '127.0.0.1',
        HIRZ_DATA_DIR: dataDir,
        HIRZ_SETUP_TOKEN: SETUP_CODE,
        HIRZ_WEB_DIR: join(process.cwd(), 'apps/web/dist'),
        HIRZ_LOG_LEVEL: 'warn',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout!.on('data', (d) => logs.push(String(d)));
    proc.stderr!.on('data', (d) => logs.push(String(d)));
    // Up to 30 s: busy CI runners (and Argon2 at boot) can be slow.
    for (let i = 0; i < 300; i++) {
      try {
        if ((await fetch(`${url}/api/v1/health`)).ok) return;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`server did not start:\n${logs.join('')}`);
  };
  const stop = () =>
    new Promise<void>((resolve) => {
      if (proc.exitCode !== null) return resolve();
      proc.once('exit', () => resolve());
      proc.kill('SIGTERM');
    });
  await launch();
  return { url, dataDir, logs, stop, restart: async () => (await stop(), await launch()) };
}

/** Virtual platform authenticator with user verification and PRF (CDP WebAuthn domain). */
export async function addVirtualAuthenticator(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: true,
    },
  });
  return cdp;
}

/** Collect CSP / Trusted Types violations; tests assert this stays empty. */
export function watchViolations(page: Page): string[] {
  const v: string[] = [];
  page.on('console', (m) => {
    const text = m.text();
    if (/Content Security Policy|Trusted Type|TrustedScriptURL|TrustedHTML/i.test(text)) v.push(text);
  });
  page.on('pageerror', (e) => v.push(`pageerror: ${e.message}`));
  return v;
}
