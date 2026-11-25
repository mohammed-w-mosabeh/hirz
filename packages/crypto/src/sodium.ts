import sodiumModule from 'libsodium-wrappers-sumo';

let initialized: Promise<typeof sodiumModule> | undefined;

/** Resolve libsodium once (WASM init). Every exported crypto function awaits this. */
export function sodium(): Promise<typeof sodiumModule> {
  initialized ??= sodiumModule.ready.then(() => sodiumModule);
  return initialized;
}

export class CryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CryptoError';
  }
}
