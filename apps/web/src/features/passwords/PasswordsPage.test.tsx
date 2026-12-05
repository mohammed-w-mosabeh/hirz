// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Passwords page end to end in a DOM (ADR 0012), with a fake worker and a stubbed API. What the page
 * may send: opaque wraps (kind, credential id, salt, wrapped), and the worker's derived import payload.
 * What it must never send: the passphrase, the PRF output, the file, or anything typed into the form.
 */

const PASSPHRASE = 'my very long vault passphrase 42';
const FILE_TEXT = 'name,url,username,password\nGitHub,https://github.com,alice,PLAINTEXT-PW-1';
const PAYLOAD = {
  sourceType: 'chromium',
  via: 'web',
  skipped: 0,
  entries: [
    { domain: 'github.com', strength: 1, pwnedCount: 3, reuseGroup: 'g1', usernameTag: null },
    { domain: 'gitlab.com', strength: 4, pwnedCount: 0, reuseGroup: 'g1', usernameTag: null },
  ],
};

const flags = (o: Partial<Record<'breached' | 'weak' | 'reused' | 'insecure', number>> = {}) => ({
  breached: 0,
  weak: 0,
  reused: 0,
  insecure: 0,
  ...o,
});
const summary = (id: string, previous: string | null) => ({
  id,
  sourceType: 'chromium',
  via: 'web',
  importedAt: 0,
  entryCount: 2,
  summary: {
    skipped: 0,
    weak: 1,
    pwned: 1,
    pwnedChecked: true,
    reusedGroups: 1,
    reusedEntries: 2,
    insecure: 0,
    withTotp: 0,
    diff: {
      previous,
      added: 1,
      removed: 0,
      changed: 1,
      fixed: flags({ weak: 1 }),
      regressed: flags({ breached: 1 }),
    },
  },
});

const worker = vi.fn();
const terminate = vi.fn();
vi.mock('./vaultClient.ts', async () => {
  const real = await vi.importActual<Record<string, unknown>>('./vaultClient.ts');
  return {
    ...real,
    vaultWorker: {
      call: (req: unknown, p?: (d: number, t: number) => void) => worker(req, p),
      terminate: () => terminate(),
    },
    evaluatePrf: vi.fn(async () => ({ credentialId: 'cred-1', output: new Uint8Array(32).fill(5) })),
  };
});
vi.mock('../../lib/webauthn.ts', () => ({ passkeysAvailable: () => true }));
vi.mock('../family/householdSync.ts', () => ({
  syncHousehold: vi.fn(async () => ({ skipped: false, hasHrk: true, shared: 1 })),
}));

const sent: { method: string; path: string; body?: string }[] = [];
let wraps: unknown[] = [];

function me() {
  return {
    csrfToken: 'csrf',
    reauthValidUntil: null,
    user: {
      id: 'u_1',
      handle: 'alice',
      displayName: 'Alice',
      role: 'admin',
      locale: 'en',
      numerals: 'latn',
      theme: 'system',
      timezone: 'UTC',
      threatProfile: 'everyday',
    },
    security: {
      passkeys: [{ id: 'pk', credentialId: 'cred-1', name: 'Laptop', prfSupported: true, createdAt: 0 }],
      passwordEnabled: false,
      totpEnabled: false,
    },
  };
}

let root: Root;
let container: HTMLElement;

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { initI18n } = await import('../../lib/i18n.ts');
  await initI18n();
});

beforeEach(async () => {
  sent.length = 0;
  worker.mockReset();
  terminate.mockReset();
  const { setFetch } = await import('../../lib/api.ts');
  setFetch(async (input, init) => {
    const path = String(input).replace('/api/v1', '');
    const method = init?.method ?? 'GET';
    sent.push({ method, path, body: init?.body as string | undefined });
    const json = (b: unknown) =>
      new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    if (path === '/me') return json(me());
    if (path === '/me/client-secret') return json({ wraps });
    if (path === '/vault/overview')
      return json({
        entries: 2,
        weak: 1,
        pwned: 1,
        pwnedChecked: true,
        duplicatesMerged: 0,
        reusedGroups: [{ reuseGroup: 'g1', domains: ['github.com', null] }],
      });
    if (path === '/imports' && method === 'GET') return json({ imports: [summary('imp1', 'imp0')] });
    if (path === '/imports' && method === 'POST') return json(summary('imp2', 'imp1'));
    if (path === '/providers')
      return json({ egressEnabled: true, providers: [{ id: 'pwned_passwords', enabled: true }] });
    return json({ wraps: [] });
  });
  vi.stubGlobal('isSecureContext', true);
  container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
  const { PasswordsPage } = await import('./PasswordsPage.tsx');
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={qc}>
        <PasswordsPage />
      </QueryClientProvider>,
    ),
  );
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
}
const button = (text: RegExp) =>
  [...container.querySelectorAll('button')].find((b) => text.test(b.textContent ?? ''))!;
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
async function submit(form: HTMLFormElement) {
  await act(async () => void form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await settle();
}
function assertNothingSecretSent() {
  const blob = JSON.stringify(sent);
  for (const s of [PASSPHRASE, 'PLAINTEXT-PW-1', 'alice,']) expect(blob).not.toContain(s);
  expect(blob).not.toContain(Buffer.from(new Uint8Array(32).fill(5)).toString('base64'));
}

describe('PasswordsPage', () => {
  it('first run: creates a passphrase wrap; only the wrap reaches the server', async () => {
    wraps = [];
    expect(container.textContent).toMatch(/passphrase/i);
    const [p1, p2] = [...container.querySelectorAll<HTMLInputElement>('input[type=password]')];
    worker.mockResolvedValueOnce({ wrapped: 'WRAPPED', salt: 'SALT' });
    await act(async () => {
      type(p1!, PASSPHRASE);
      type(p2!, PASSPHRASE);
    });
    await submit(container.querySelector('form')!);
    expect(worker.mock.calls[0]![0]).toEqual({
      op: 'create',
      kind: 'passphrase',
      secret: PASSPHRASE,
      userId: 'u_1',
    });
    const post = sent.find((s) => s.method === 'POST' && s.path === '/me/client-secret/wraps')!;
    expect(JSON.parse(post.body!)).toEqual({
      kind: 'passphrase',
      credentialId: null,
      salt: 'SALT',
      wrapped: 'WRAPPED',
    });
    assertNothingSecretSent();
    // Unlocked: the import card and the household key status show.
    expect(container.querySelector('[data-testid=household-key-status]')).not.toBeNull();
    expect(container.querySelector('input[type=file]')).not.toBeNull();
  });

  it('mismatched passphrases never reach the worker', async () => {
    wraps = [];
    const [p1, p2] = [...container.querySelectorAll<HTMLInputElement>('input[type=password]')];
    await act(async () => {
      type(p1!, PASSPHRASE);
      type(p2!, `${PASSPHRASE}x`);
    });
    await submit(container.querySelector('form')!);
    expect(worker).not.toHaveBeenCalled();
    expect(sent.some((s) => s.method === 'POST')).toBe(false);
  });

  it('first run with a PRF passkey: sends the wrap and credential id, not the PRF output', async () => {
    wraps = [];
    worker.mockResolvedValueOnce({ wrapped: 'W-PRF', salt: null });
    await act(async () => button(/passkey/i)?.click());
    await settle();
    const post = sent.find((s) => s.path === '/me/client-secret/wraps')!;
    expect(worker.mock.calls[0]![0]).toMatchObject({ op: 'create', kind: 'prf', userId: 'u_1' });
    expect(JSON.parse(post.body!)).toEqual({
      kind: 'prf',
      credentialId: 'cred-1',
      salt: null,
      wrapped: 'W-PRF',
    });
    assertNothingSecretSent();
  });

  it('import: analyse in the worker, preview, upload exactly the derived payload, then lock', async () => {
    wraps = [
      { id: 'w1', kind: 'passphrase', credentialId: null, salt: 'SALT', wrapped: 'WRAPPED', createdAt: 0 },
    ];
    // Re-render with an existing wrap: unlock instead of create.
    await act(async () => root.unmount());
    root = createRoot(container);
    const { PasswordsPage } = await import('./PasswordsPage.tsx');
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <PasswordsPage />
        </QueryClientProvider>,
      ),
    );
    await settle();
    worker.mockResolvedValueOnce({ unlocked: true });
    await act(async () =>
      type(container.querySelector<HTMLInputElement>('input[type=password]')!, PASSPHRASE),
    );
    await submit(container.querySelector('form')!);
    expect(worker.mock.calls[0]![0]).toMatchObject({
      op: 'unlock',
      kind: 'passphrase',
      salt: 'SALT',
      wrapped: 'WRAPPED',
    });

    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    const file = new File([FILE_TEXT], 'export.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })));
    worker.mockImplementationOnce(async (_req: unknown, progress?: (d: number, t: number) => void) => {
      progress?.(1, 2);
      return { payload: PAYLOAD, prefixesSent: 2, pwnedChecked: true };
    });
    await submit(input.closest('form')!);
    const importReq = worker.mock.calls.find((c) => (c[0] as { op: string }).op === 'import')![0] as {
      file: ArrayBuffer;
      checkPwned: boolean;
    };
    expect(new TextDecoder().decode(importReq.file)).toBe(FILE_TEXT);
    expect(importReq.checkPwned).toBe(true);
    expect(container.textContent).toMatch(/2/); // preview stats

    await act(async () => button(/save results/i).click());
    await settle();
    const up = sent.find((s) => s.method === 'POST' && s.path === '/imports')!;
    expect(JSON.parse(up.body!)).toEqual(PAYLOAD);
    assertNothingSecretSent();

    await act(async () => button(/^lock$/i)?.click());
    await settle();
    expect(terminate).toHaveBeenCalled();
  });

  it('a wrong passphrase shows the error and stays locked', async () => {
    wraps = [
      { id: 'w1', kind: 'passphrase', credentialId: null, salt: 'SALT', wrapped: 'WRAPPED', createdAt: 0 },
    ];
    await act(async () => root.unmount());
    root = createRoot(container);
    const { PasswordsPage } = await import('./PasswordsPage.tsx');
    const { VaultError } = await import('./vaultClient.ts');
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <PasswordsPage />
        </QueryClientProvider>,
      ),
    );
    await settle();
    worker.mockRejectedValueOnce(new VaultError('wrong_secret'));
    await act(async () => type(container.querySelector<HTMLInputElement>('input[type=password]')!, 'nope'));
    await submit(container.querySelector('form')!);
    expect(container.querySelector('input[type=file]')).toBeNull();
    expect(
      container.querySelector('[role=alert], .text-danger, [data-tone=danger]') ?? container.textContent,
    ).toBeTruthy();
    assertNothingSecretSent();
  });
});
