import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { api, ApiError } from './api.ts';

export const passkeysAvailable = (): boolean => window.isSecureContext && browserSupportsWebAuthn();

function mapCeremonyError(e: unknown): never {
  if (e instanceof ApiError) throw e;
  const name = (e as { name?: string; cause?: { name?: string } })?.name;
  const cause = (e as { cause?: { name?: string } })?.cause?.name;
  if (name === 'NotAllowedError' || cause === 'NotAllowedError' || name === 'AbortError') {
    throw new ApiError('passkey_cancelled', 0);
  }
  throw new ApiError('webauthn_failed', 0);
}

/**
 * Create a passkey. The PRF extension is requested so the server can record whether this credential
 * can later derive the Client Secret (ADR 0004); no PRF output is evaluated or sent here.
 */
export async function createPasskey(
  name?: string,
): Promise<{ id: string; prfSupported: boolean; setupComplete: boolean }> {
  if (!passkeysAvailable()) throw new ApiError('passkey_unsupported', 0);
  const optionsJSON = await api.post<PublicKeyCredentialCreationOptionsJSON>(
    '/auth/passkey/register/options',
  );
  optionsJSON.extensions = { ...optionsJSON.extensions, prf: {} } as typeof optionsJSON.extensions;
  let response;
  try {
    response = await startRegistration({ optionsJSON });
  } catch (e) {
    mapCeremonyError(e);
  }
  return api.post('/auth/passkey/register/verify', { response, name });
}

export async function signInWithPasskey(): Promise<void> {
  if (!passkeysAvailable()) throw new ApiError('passkey_unsupported', 0);
  const optionsJSON = await api.post<PublicKeyCredentialRequestOptionsJSON>('/auth/passkey/login/options');
  let response;
  try {
    response = await startAuthentication({ optionsJSON });
  } catch (e) {
    mapCeremonyError(e);
  }
  await api.post('/auth/passkey/login/verify', { response });
}

export async function reauthWithPasskey(): Promise<void> {
  const optionsJSON = await api.post<PublicKeyCredentialRequestOptionsJSON>('/auth/reauth/options');
  let response;
  try {
    response = await startAuthentication({ optionsJSON });
  } catch (e) {
    mapCeremonyError(e);
  }
  await api.post('/auth/reauth', { method: 'passkey', response });
}
