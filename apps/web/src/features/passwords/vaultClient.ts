import { ApiError } from '../../lib/api.ts';
import type { WorkerRequest, WorkerResponse, WorkerResult } from './protocol.ts';

type Req = WorkerRequest extends infer R ? (R extends WorkerRequest ? Omit<R, 'id'> : never) : never;

/** Lazily started import worker (keeps libsodium, zxcvbn and the PSL out of the main bundle). */
class VaultWorker {
  private worker: Worker | undefined;
  private next = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (r: WorkerResult) => void;
      reject: (e: unknown) => void;
      progress?: (d: number, t: number) => void;
    }
  >();

  private get w(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./import.worker.ts', import.meta.url), {
        type: 'module',
        name: 'hirz-import',
      });
      this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const p = this.pending.get(ev.data.id);
        if (!p) return;
        if (ev.data.progress) return p.progress?.(ev.data.progress.done, ev.data.progress.total);
        this.pending.delete(ev.data.id);
        if (ev.data.error) p.reject(new VaultError(ev.data.error));
        else p.resolve(ev.data.result!);
      };
    }
    return this.worker;
  }

  call<T extends WorkerResult>(req: Req, progress?: (done: number, total: number) => void): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: WorkerResult) => void, reject, progress });
      // The file buffer is transferred, not copied: the page no longer holds it afterwards.
      const transfer = req.op === 'import' || req.op === 'csvColumns' ? [req.file] : [];
      this.w.postMessage({ ...req, id }, transfer);
    });
  }

  /** Drop the worker entirely (clears the Client Secret and any leftover memory). */
  terminate(): void {
    this.worker?.terminate();
    this.worker = undefined;
    for (const p of this.pending.values()) p.reject(new VaultError('locked'));
    this.pending.clear();
  }
}

export class VaultError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'VaultError';
    this.code = code;
  }
}

export const vaultWorker = new VaultWorker();

const b64urlToBytes = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const bytesToB64url = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/**
 * Evaluate the passkey PRF locally (ADR 0012): a WebAuthn assertion with a random local challenge that is
 * never sent anywhere. The PRF output goes straight to the worker.
 */
export async function evaluatePrf(
  credentialIds: string[],
): Promise<{ credentialId: string; output: Uint8Array }> {
  const salt = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('hirz-cs-v1')));
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        allowCredentials: credentialIds.map((id) => ({ type: 'public-key' as const, id: b64urlToBytes(id) })),
        userVerification: 'required',
        timeout: 120_000,
        extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch {
    throw new ApiError('passkey_cancelled', 0);
  }
  const first = (
    cred?.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } } | undefined
  )?.prf?.results?.first;
  if (!cred || !first) throw new VaultError('prf_unavailable');
  return { credentialId: bytesToB64url(cred.rawId), output: new Uint8Array(first) };
}
