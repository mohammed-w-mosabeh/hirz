import type { PluginProviderId } from '@hirz/shared';
import type { Egress } from '../egress/egress.ts';
import { EgressError } from '../egress/egress.ts';
import { JobError } from '../jobs/worker.ts';
import {
  parseHibpAccount,
  parseHibpCatalog,
  parseXposedOrNot,
  ParseError,
  type CatalogBreach,
} from './parse.ts';

/** Breach providers behind one interface (PLAN §18.3, ADR 0011). */
export type BuiltinCheckProviderId = 'hibp_account' | 'xposedornot';
/** Built-ins, or a breach plugin (ADR 0044). */
export type CheckProviderId = BuiltinCheckProviderId | PluginProviderId;

export interface AccountBreachProvider {
  readonly id: CheckProviderId;
  /** Names of breaches containing `email`. Throws JobError on failure. */
  breachesFor(email: string): Promise<string[]>;
}

export interface CatalogProvider {
  fetchCatalog(): Promise<CatalogBreach[]>;
}

const HIBP = 'https://haveibeenpwned.com/api/v3';
const XON = 'https://api.xposedornot.com/v1';
const DEFAULT_HIBP_INTERVAL_MS = 6_000;

/** Map transport/HTTP failures to job errors: retryable unless retrying can't help. */
export function toJobError(e: unknown): JobError {
  if (e instanceof JobError) return e;
  if (e instanceof ParseError) return new JobError('bad_response');
  if (e instanceof EgressError) {
    const permanent = [
      'egress_disabled',
      'provider_disabled',
      'provider_unknown',
      'host_not_allowed',
    ].includes(e.code);
    return new JobError(e.code, { permanent });
  }
  return new JobError('internal');
}

export function httpError(status: number, headers: Record<string, string>, now: number): JobError {
  if (status === 429) {
    const s = Number(headers['retry-after']);
    return new JobError('rate_limited', { retryAt: now + (Number.isFinite(s) && s > 0 ? s * 1000 : 60_000) });
  }
  if (status === 401 || status === 403) return new JobError('auth', { permanent: true });
  return new JobError(`http_${status}`);
}

/** Spaces calls to one provider (HIBP keys are rate limited per minute). Single process. */
export class RateGate {
  private next = 0;
  private readonly intervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  constructor(intervalMs: number, sleep?: (ms: number) => Promise<void>) {
    this.intervalMs = intervalMs;
    this.sleep = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }
  async wait(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.intervalMs;
    if (at > now) await this.sleep(at - now);
  }
}

export class HibpAccountProvider implements AccountBreachProvider {
  readonly id = 'hibp_account' as const;
  private readonly egress: Egress;
  private readonly gate: RateGate;
  constructor(egress: Egress, gate = new RateGate(DEFAULT_HIBP_INTERVAL_MS)) {
    this.egress = egress;
    this.gate = gate;
  }

  async breachesFor(email: string): Promise<string[]> {
    try {
      const key = await this.egress.apiKey('hibp_account');
      if (!key) throw new JobError('provider_key_required', { permanent: true });
      await this.gate.wait();
      const url = `${HIBP}/breachedaccount/${encodeURIComponent(email)}?truncateResponse=true`;
      const res = await this.egress.json('hibp_account', url, { headers: { 'hibp-api-key': key } });
      if (res.status === 404) return [];
      if (res.status !== 200) throw httpError(res.status, res.headers, Date.now());
      return parseHibpAccount(res.data);
    } catch (e) {
      throw toJobError(e);
    }
  }
}

export class XposedOrNotProvider implements AccountBreachProvider {
  readonly id = 'xposedornot' as const;
  private readonly egress: Egress;
  private readonly gate: RateGate;
  constructor(egress: Egress, gate = new RateGate(1_000)) {
    this.egress = egress;
    this.gate = gate;
  }

  async breachesFor(email: string): Promise<string[]> {
    try {
      await this.gate.wait();
      const res = await this.egress.request(
        'xposedornot',
        `${XON}/check-email/${encodeURIComponent(email)}`,
        {
          headers: { accept: 'application/json' },
        },
      );
      if (res.status === 429) throw httpError(429, res.headers, Date.now());
      // "Not found" comes back as 404 with {"Error":"Not found"}; parse it either way.
      if (res.status !== 200 && res.status !== 404) throw httpError(res.status, res.headers, Date.now());
      let body: unknown;
      try {
        body = JSON.parse(res.body.toString('utf8'));
      } catch {
        if (res.status === 404) return [];
        throw new ParseError('xposedornot');
      }
      return parseXposedOrNot(body);
    } catch (e) {
      throw toJobError(e);
    }
  }
}

export class HibpCatalogProvider implements CatalogProvider {
  private readonly egress: Egress;
  constructor(egress: Egress) {
    this.egress = egress;
  }
  async fetchCatalog(): Promise<CatalogBreach[]> {
    try {
      // ~1 MB today; allow growth.
      const res = await this.egress.json('hibp_catalog', `${HIBP}/breaches`, { maxBytes: 16 * 1024 * 1024 });
      if (res.status !== 200) throw httpError(res.status, res.headers, Date.now());
      const { breaches } = parseHibpCatalog(res.data);
      if (breaches.length === 0) throw new JobError('bad_response');
      return breaches;
    } catch (e) {
      throw toJobError(e);
    }
  }
}
