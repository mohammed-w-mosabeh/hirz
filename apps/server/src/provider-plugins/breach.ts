import type { PluginManifest, PluginProviderId } from '@hirz/shared';
import type { Egress } from '../egress/egress.ts';
import { JobError } from '../jobs/worker.ts';
import { httpError, RateGate, toJobError, type AccountBreachProvider } from '../breaches/providers.ts';
import { ParseError } from '../breaches/parse.ts';

const MAX_NAMES = 1_000;
const MAX_NAME_LEN = 200;
const MAX_BODY = 1024 * 1024;

type Step = { field: string } | { each: true };

/** `breaches[].name` → [{field:'breaches'},{each},{field:'name'}]. The manifest schema checked the syntax. */
export function parsePath(path: string): Step[] {
  const steps: Step[] = [];
  for (const m of path.matchAll(/([A-Za-z_][A-Za-z0-9_]*)|(\[\])/g)) {
    steps.push(m[1] ? { field: m[1] } : { each: true });
  }
  return steps;
}

/**
 * Values at `path` in untrusted JSON: own properties only, strings only, trimmed, bounded, de-duplicated.
 * Throws ParseError if the path doesn't fit the shape (a changed API should fail loudly, not report "none").
 */
export function extractNames(body: unknown, path: string): string[] {
  let values: unknown[] = [body];
  for (const step of parsePath(path)) {
    const next: unknown[] = [];
    for (const v of values) {
      if ('each' in step) {
        if (!Array.isArray(v)) throw new ParseError('plugin');
        next.push(...v);
      } else {
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new ParseError('plugin');
        if (Object.hasOwn(v, step.field)) next.push((v as Record<string, unknown>)[step.field]);
      }
      if (next.length > MAX_NAMES * 4) throw new ParseError('plugin');
    }
    values = next;
  }
  const out = new Set<string>();
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const name = v.trim();
    if (name && name.length <= MAX_NAME_LEN) out.add(name);
    if (out.size >= MAX_NAMES) break;
  }
  return [...out];
}

/** A breach lookup described by a plugin manifest (ADR 0044). */
export class PluginBreachProvider implements AccountBreachProvider {
  readonly id: PluginProviderId;
  private readonly m: PluginManifest;
  private readonly egress: Egress;
  private readonly gate: RateGate;
  constructor(id: PluginProviderId, manifest: PluginManifest, egress: Egress, gate?: RateGate) {
    this.id = id;
    this.m = manifest;
    this.egress = egress;
    this.gate = gate ?? new RateGate(manifest.rateLimitMs);
  }

  async breachesFor(email: string): Promise<string[]> {
    try {
      let key: string | undefined;
      if (this.m.apiKey === 'required') {
        key = await this.egress.apiKey(this.id);
        if (!key) throw new JobError('provider_key_required', { permanent: true });
      }
      const headers: Record<string, string> = { accept: 'application/json' };
      for (const [name, value] of Object.entries(this.m.request.headers)) {
        headers[name.toLowerCase()] = value.replaceAll('{apiKey}', key ?? '');
      }
      await this.gate.wait();
      const url = this.m.request.url.replace('{email}', encodeURIComponent(email));
      const res = await this.egress.request(this.id, url, { headers, maxBytes: MAX_BODY });
      if (this.m.response.notFound.includes(res.status)) return [];
      if (res.status < 200 || res.status > 299) throw httpError(res.status, res.headers, Date.now());
      let body: unknown;
      try {
        body = JSON.parse(res.body.toString('utf8'));
      } catch {
        throw new ParseError('plugin');
      }
      return extractNames(body, this.m.response.breachNames);
    } catch (e) {
      throw toJobError(e);
    }
  }
}
