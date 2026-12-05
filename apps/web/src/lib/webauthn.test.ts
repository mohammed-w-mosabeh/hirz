import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Passkey ceremonies (ADR 0004): PRF is requested at registration, never evaluated or sent here. */

const posted: { path: string; body?: unknown }[] = [];
const startRegistration = vi.fn();
const startAuthentication = vi.fn();
let supported = true;

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => supported,
  startRegistration: (o: unknown) => startRegistration(o),
  startAuthentication: (o: unknown) => startAuthentication(o),
}));
vi.mock('./api.ts', async () => {
  const real = await vi.importActual<typeof import('./api.ts')>('./api.ts');
  return {
    ...real,
    api: {
      post: vi.fn(async (path: string, body?: unknown) => {
        posted.push({ path, body });
        return path.endsWith('/options') ? { challenge: 'c', extensions: { credProps: true } } : { ok: true };
      }),
    },
  };
});

beforeEach(() => {
  posted.length = 0;
  supported = true;
  vi.stubGlobal('window', { isSecureContext: true });
  startRegistration
    .mockReset()
    .mockResolvedValue({ id: 'cred', clientExtensionResults: { prf: { enabled: true } } });
  startAuthentication.mockReset().mockResolvedValue({ id: 'cred' });
});
afterEach(() => vi.unstubAllGlobals());

describe('webauthn', () => {
  it('registration asks for PRF support but sends no PRF output', async () => {
    const { createPasskey } = await import('./webauthn.ts');
    await createPasskey('Laptop');
    const opts = startRegistration.mock.calls[0]![0].optionsJSON;
    expect(opts.extensions).toEqual({ credProps: true, prf: {} });
    expect(posted.map((p) => p.path)).toEqual([
      '/auth/passkey/register/options',
      '/auth/passkey/register/verify',
    ]);
    expect(JSON.stringify(posted[1]!.body)).not.toMatch(/"results"|"first"/);
  });

  it('sign-in and re-auth post the assertion to their own endpoints', async () => {
    const { signInWithPasskey, reauthWithPasskey } = await import('./webauthn.ts');
    await signInWithPasskey();
    await reauthWithPasskey();
    expect(posted.map((p) => p.path)).toEqual([
      '/auth/passkey/login/options',
      '/auth/passkey/login/verify',
      '/auth/reauth/options',
      '/auth/reauth',
    ]);
    expect(posted[3]!.body).toEqual({ method: 'passkey', response: { id: 'cred' } });
  });

  it('maps ceremony errors to stable codes', async () => {
    const { createPasskey, signInWithPasskey, reauthWithPasskey, passkeysAvailable } =
      await import('./webauthn.ts');
    startRegistration.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'NotAllowedError' }));
    await expect(createPasskey()).rejects.toMatchObject({ code: 'passkey_cancelled' });
    startAuthentication.mockRejectedValueOnce({ name: 'Error', cause: { name: 'NotAllowedError' } });
    await expect(signInWithPasskey()).rejects.toMatchObject({ code: 'passkey_cancelled' });
    startAuthentication.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'AbortError' }));
    await expect(reauthWithPasskey()).rejects.toMatchObject({ code: 'passkey_cancelled' });
    startAuthentication.mockRejectedValueOnce(new TypeError('boom'));
    await expect(signInWithPasskey()).rejects.toMatchObject({ code: 'webauthn_failed' });
    supported = false;
    expect(passkeysAvailable()).toBe(false);
    await expect(createPasskey()).rejects.toMatchObject({ code: 'passkey_unsupported' });
    await expect(signInWithPasskey()).rejects.toMatchObject({ code: 'passkey_unsupported' });
  });
});
