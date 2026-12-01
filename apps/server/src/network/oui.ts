import type { HirzDb } from '@hirz/db';
import type { Egress } from '../egress/egress.ts';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import { toJobError } from '../breaches/providers.ts';
import { JobError } from '../jobs/worker.ts';

/** MAC vendor names from Wireshark's manuf, fetched at runtime (ADR 0024 amendment 2.6b). */

export const JOB_OUI_SYNC = 'oui-sync';
const MANUF_URL = 'https://www.wireshark.org/download/automated/data/manuf';
const WEEK = 7 * 86_400_000;
const MAX_ENTRIES = 200_000;

export interface OuiEntry {
  prefix: string;
  bits: number;
  vendor: string;
}

/**
 * Parse manuf lines: `AA:BB:CC<TAB>Short<TAB>Long name` or `AA:BB:CC:D0:00:00/28<TAB>…`. Strict: other
 * lines are skipped. Prefixes are stored as lowercase hex without separators, cut to `bits`.
 */
export function parseManuf(text: string): OuiEntry[] {
  const out = new Map<string, OuiEntry>();
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [rawPrefix, short, long] = line.split('\t');
    if (!rawPrefix || !short) continue;
    const m = /^((?:[0-9A-Fa-f]{2}[:-]){2,5}[0-9A-Fa-f]{2})(?:\/(24|28|36))?$/.exec(rawPrefix.trim());
    if (!m) continue;
    const hex = m[1]!.replace(/[:-]/g, '').toLowerCase();
    const bits = m[2] ? Number(m[2]) : hex.length === 6 ? 24 : 0;
    if (bits === 0 || hex.length * 4 < bits) continue;
    // eslint-disable-next-line no-control-regex
    const vendor = (long?.trim() || short.trim()).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120);
    if (!vendor) continue;
    const prefix = hex.slice(0, bits / 4);
    out.set(`${bits}:${prefix}`, { prefix: `${bits}:${prefix}`, bits, vendor });
    if (out.size > MAX_ENTRIES) break;
  }
  return [...out.values()];
}

/** Locally administered bit: randomised / private MAC addresses (no vendor). */
export const isPrivateMac = (mac: string) => (parseInt(mac.slice(0, 2), 16) & 0x02) !== 0;

export class OuiService {
  private readonly h: HirzDb;
  private readonly egress: Egress;
  private readonly providers: ProvidersRepo;
  private cache: Map<string, string> | undefined;
  constructor(h: HirzDb, egress: Egress, providers: ProvidersRepo) {
    this.h = h;
    this.egress = egress;
    this.providers = providers;
  }

  async enabled(): Promise<boolean> {
    return this.egress.enabled && !!(await this.providers.get('oui_manuf'))?.enabled;
  }

  private async table(): Promise<Map<string, string>> {
    if (!this.cache) {
      const rows = await this.h.db.select().from(this.h.t.ouiPrefixes);
      this.cache = new Map(rows.map((r) => [r.prefix, r.vendor]));
    }
    return this.cache;
  }

  /** Longest-prefix vendor for a MAC; null for private MACs or unknown prefixes. */
  async vendor(mac: string | null): Promise<string | null> {
    if (!mac || isPrivateMac(mac)) return null;
    const hex = mac.replace(/:/g, '').toLowerCase();
    const t = await this.table();
    for (const bits of [36, 28, 24]) {
      const v = t.get(`${bits}:${hex.slice(0, bits / 4)}`);
      if (v) return v;
    }
    return null;
  }

  async replace(entries: OuiEntry[]): Promise<void> {
    const t = this.h.t.ouiPrefixes;
    await this.h.db.delete(t);
    for (let i = 0; i < entries.length; i += 500) await this.h.db.insert(t).values(entries.slice(i, i + 500));
    this.cache = undefined;
  }

  async sync(): Promise<number> {
    try {
      const res = await this.egress.request('oui_manuf', MANUF_URL, {
        maxBytes: 16 * 1024 * 1024,
        timeoutMs: 60_000,
      });
      if (res.status !== 200) throw new JobError(`http_${res.status}`);
      const entries = parseManuf(res.body.toString('utf8'));
      // An empty or broken file keeps the previous copy.
      if (entries.length < 1000) throw new JobError('bad_response');
      await this.replace(entries);
      return entries.length;
    } catch (e) {
      throw toJobError(e);
    }
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_OUI_SYNC]: async () => {
      if (await this.enabled()) await this.sync();
    },
  };

  /** Weekly, as the file's maintainers ask. */
  readonly schedules: Schedule[] = [
    async (now) =>
      (await this.enabled())
        ? [{ kind: JOB_OUI_SYNC, payload: {}, dedupeKey: `${JOB_OUI_SYNC}:w${Math.floor(now / WEEK)}` }]
        : [],
  ];
}
