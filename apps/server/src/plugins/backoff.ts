import { HirzError } from '@hirz/shared';

/**
 * Progressive backoff for authentication failures, keyed per (ip, handle) and per ip.
 * After FREE failures, each further failure doubles the required wait (max 15 min).
 * In-memory: resets on restart, which is acceptable for a single-node self-hosted app.
 */
const FREE = 3;
const MAX_WAIT_MS = 15 * 60_000;

interface Entry {
  failures: number;
  lockedUntil: number;
}

export class Backoff {
  private readonly map = new Map<string, Entry>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  check(...keys: string[]): void {
    const now = this.now();
    for (const k of keys) {
      const e = this.map.get(k);
      if (e && e.lockedUntil > now) {
        const err = new HirzError('rate_limited');
        (err as HirzError & { retryAfter: number }).retryAfter = Math.ceil((e.lockedUntil - now) / 1000);
        throw err;
      }
    }
  }

  fail(...keys: string[]): void {
    const now = this.now();
    for (const k of keys) {
      const e = this.map.get(k) ?? { failures: 0, lockedUntil: 0 };
      e.failures += 1;
      if (e.failures > FREE) e.lockedUntil = now + Math.min(MAX_WAIT_MS, 1000 * 2 ** (e.failures - FREE));
      this.map.set(k, e);
    }
    if (this.map.size > 10_000) this.prune();
  }

  succeed(...keys: string[]): void {
    for (const k of keys) this.map.delete(k);
  }

  private prune(): void {
    const now = this.now();
    for (const [k, e] of this.map) if (e.lockedUntil < now - MAX_WAIT_MS) this.map.delete(k);
  }
}
