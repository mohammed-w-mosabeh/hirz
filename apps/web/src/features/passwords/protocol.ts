import type { ImportCreate } from '@hirz/shared';

/** Messages between the page and the import worker. Types only: no runtime code in the main bundle. */
export type WrapKind = 'prf' | 'passphrase' | 'device';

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
  | {
      op: 'import';
      file: ArrayBuffer;
      source: string | null;
      checkPwned: boolean;
      /** Column mapping for the generic CSV source (ADR 0021). */
      mapping?: Record<string, string>;
    }
  /** Generic CSV: the header's column names and the row count. Never cell values. */
  | { op: 'csvColumns'; file: ArrayBuffer }
  /** Household keys (ADR 0019): derive the box key pair from the CS; open the sealed HRK if given. */
  | { op: 'household'; sealedHrk: string | null }
  /** First HRK of the household, sealed to the caller's own key. */
  | { op: 'createHrk' }
  /** Seal the held HRK to each member's public key. */
  | { op: 'sealFor'; members: { userId: string; publicKey: string }[] }
);

export type WorkerResult =
  | { unlocked: boolean }
  | { wrapped: string; salt: string | null }
  | { payload: ImportCreate; prefixesSent: number; pwnedChecked: boolean }
  | { publicKey: string; hasHrk: boolean; hrkUnreadable: boolean }
  | { sealed: string; forKey: string }
  | { seals: { userId: string; sealed: string; forKey: string }[] }
  | { columns: string[]; rows: number; guess: Record<string, string> };

export interface WorkerResponse {
  id: number;
  result?: WorkerResult;
  error?: string;
  progress?: { done: number; total: number };
}
