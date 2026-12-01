import type { ProviderId } from '@hirz/shared';
import type { Egress } from '../egress/egress.ts';
import { toJobError } from '../breaches/providers.ts';
import type { JobQueue } from '../jobs/queue.ts';
import { JobError, type JobHandler, type Schedule } from '../jobs/worker.ts';
import type { AccountsRepo, DatasetId } from '../repos/accounts.ts';
import type { MetaRepo } from '../repos/meta.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import { DatasetParseError, parseJdm, parsePasskeysV1, parseTwofaV4 } from './datasets.ts';

export const JOB_DATASETS_SYNC = 'datasets-sync';
export const metaSyncedKey = (d: DatasetId) => `datasets.${d}.synced_at`;
const WEEK = 7 * 86_400_000;

interface Source {
  dataset: DatasetId;
  provider: ProviderId;
  url: string;
  parse: (json: unknown) => Map<string, object>;
}
export const DATASET_SOURCES: readonly Source[] = [
  {
    dataset: 'twofa',
    provider: 'twofa_directory',
    url: 'https://api.2fa.directory/v4/all.json',
    parse: parseTwofaV4,
  },
  {
    dataset: 'passkeys',
    provider: 'passkeys_directory',
    url: 'https://passkeys-api.2fa.directory/v1/all.json',
    parse: parsePasskeysV1,
  },
  {
    // Account deletion links (ADR 0028). MIT repository; the data file isn't named in the licence.
    dataset: 'deletion',
    provider: 'justdeleteme',
    url: 'https://raw.githubusercontent.com/jdm-contrib/jdm/master/_data/sites.json',
    parse: parseJdm,
  },
];

export interface DatasetSyncDeps {
  accounts: AccountsRepo;
  providers: ProvidersRepo;
  meta: MetaRepo;
  queue: JobQueue;
  egress: Egress;
}

/** Weekly 2FA / passkeys dataset sync (PLAN §11 `datasets-sync`, ADR 0013). */
export class DatasetSync {
  private readonly d: DatasetSyncDeps;
  constructor(deps: DatasetSyncDeps) {
    this.d = deps;
  }

  async enabledSources(): Promise<Source[]> {
    if (!this.d.egress.enabled) return [];
    const s = await this.d.providers.all();
    return DATASET_SOURCES.filter((x) => s.get(x.provider)?.enabled);
  }

  async syncedAt(dataset: DatasetId): Promise<number | null> {
    const v = await this.d.meta.get(metaSyncedKey(dataset));
    return v ? Number(v) : null;
  }

  /** Fetch, parse and replace each enabled dataset. One failure doesn't stop the other. */
  async sync(now = Date.now()): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    let firstError: JobError | undefined;
    for (const src of await this.enabledSources()) {
      try {
        const res = await this.d.egress.request(src.provider, src.url, {
          headers: { accept: 'application/json' },
          timeoutMs: 30_000,
          maxBytes: 16 * 1024 * 1024,
        });
        if (res.status !== 200) throw new JobError(`http_${res.status}`);
        let json: unknown;
        try {
          json = JSON.parse(res.body.toString('utf8'));
        } catch {
          throw new DatasetParseError('invalid json');
        }
        const data = src.parse(json);
        // An empty result is far more likely a broken upstream than a world without 2FA.
        if (data.size === 0) throw new DatasetParseError('empty dataset');
        await this.d.accounts.replaceDataset(src.dataset, data, now);
        await this.d.meta.set(metaSyncedKey(src.dataset), String(now));
        counts[src.dataset] = data.size;
      } catch (e) {
        firstError ??= e instanceof DatasetParseError ? new JobError('bad_response') : toJobError(e);
      }
    }
    if (firstError) throw firstError;
    return counts;
  }

  async requestSync(now = Date.now()): Promise<boolean> {
    return !!(await this.d.queue.enqueue(
      JOB_DATASETS_SYNC,
      {},
      { dedupeKey: `${JOB_DATASETS_SYNC}:m${Math.floor(now / 60_000)}` },
    ));
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_DATASETS_SYNC]: async () => {
      await this.sync();
    },
  };

  /** Once a week; the first tick after a provider is enabled runs it straight away. */
  readonly schedules: Schedule[] = [
    async (now) =>
      (await this.enabledSources()).length
        ? [
            {
              kind: JOB_DATASETS_SYNC,
              payload: {},
              dedupeKey: `${JOB_DATASETS_SYNC}:w${Math.floor(now / WEEK)}`,
            },
          ]
        : [],
  ];
}
