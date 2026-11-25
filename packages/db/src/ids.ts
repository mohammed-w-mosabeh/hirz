import { randomBytes } from 'node:crypto';

/** Prefixed random identifier, e.g. `usr_3kq...` (128 bits). */
export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(16).toString('base64url')}`;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}
