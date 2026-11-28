import type { ImportCreate } from '@hirz/shared';

/** Messages between the page and the import worker. Types only: no runtime code in the main bundle. */
export type WrapKind = 'prf' | 'passphrase';

export type WorkerRequest = { id: number } & (
  | {
      op: 'unlock';
      kind: WrapKind;
      secret: string | Uint8Array;
      salt: string | null;
      wrapped: string;
      userId: string;
    }
  | { op: 'create'; kind: WrapKind; secret: string | Uint8Array; userId: string }
  | { op: 'wrap'; kind: WrapKind; secret: string | Uint8Array; userId: string }
  | { op: 'lock' }
  | { op: 'import'; file: ArrayBuffer; source: string | null; checkPwned: boolean }
);

export type WorkerResult =
  | { unlocked: boolean }
  | { wrapped: string; salt: string | null }
  | { payload: ImportCreate; prefixesSent: number; pwnedChecked: boolean };

export interface WorkerResponse {
  id: number;
  result?: WorkerResult;
  error?: string;
  progress?: { done: number; total: number };
}
