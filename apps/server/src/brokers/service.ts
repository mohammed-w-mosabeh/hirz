import { and, asc, eq, like, or, sql } from 'drizzle-orm';
import { newId, type HirzDb, type sqliteSchema } from '@hirz/db';
import type { BrokerOverdueFact } from '@hirz/findings';
import {
  HirzError,
  REPLY_DAYS,
  type Broker,
  type BrokerList,
  type BrokerRegion,
  type BrokerRequest,
  type BrokerRequestCreate,
  type BrokerRequestStatus,
} from '@hirz/shared';
import type { Egress } from '../egress/egress.ts';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import type { MetaRepo } from '../repos/meta.ts';
import type { ProvidersRepo } from '../repos/providers.ts';
import { parseCaRegistry } from './registry.ts';

export const JOB_BROKERS_SYNC = 'brokers.sync';
const CA_REGISTRY_URL = 'https://cppa.ca.gov/data_broker_registry/registry.csv';
const META_SYNCED = 'brokers.ca_registry.synced_at';
const DAY = 86_400_000;
const MAX_REQUESTS = 500;

type RequestRow = typeof sqliteSchema.brokerRequests.$inferSelect;

/** Data broker registry, curated list and the user's deletion requests (PLAN §2.9, ADR 0033). */
export class BrokerService {
  private readonly d: {
    h: HirzDb;
    egress: Egress;
    meta: MetaRepo;
    providers: ProvidersRepo;
    curated: Broker[];
  };
  constructor(deps: BrokerService['d']) {
    this.d = deps;
  }
  private get t() {
    return this.d.h.t;
  }

  async registryEnabled(): Promise<boolean> {
    return (await this.d.providers.get('ca_broker_registry'))?.enabled ?? false;
  }

  /** Download and replace the California registry. */
  async sync(now = Date.now()): Promise<number> {
    const res = await this.d.egress.request('ca_broker_registry', CA_REGISTRY_URL, {
      timeoutMs: 30_000,
      maxBytes: 16 * 1024 * 1024,
      headers: { accept: 'text/csv' },
    });
    if (res.status !== 200) throw new HirzError('upstream_failed');
    const rows = parseCaRegistry(res.body.toString('utf8'));
    const db = this.d.h.db;
    const t = this.t.brokers;
    await db.delete(t).where(eq(t.source, 'ca_registry'));
    for (let i = 0; i < rows.length; i += 200)
      await db
        .insert(t)
        .values(rows.slice(i, i + 200).map((r) => ({ ...r, source: 'ca_registry' as const, syncedAt: now })));
    await this.d.meta.set(META_SYNCED, String(now));
    return rows.length;
  }

  async search(region: BrokerRegion | undefined, q: string | undefined, limit: number): Promise<BrokerList> {
    const needle = (q ?? '').trim().toLowerCase();
    const curated = this.d.curated.filter(
      (b) =>
        (!region || b.region === region) &&
        (!needle || b.name.toLowerCase().includes(needle) || (b.website ?? '').includes(needle)),
    );
    let registry: Broker[] = [];
    let registryTotal = 0;
    if (!region || region === 'us') {
      const t = this.t.brokers;
      const pattern = `%${needle.replace(/[\\%_]/g, '')}%`;
      const where = needle
        ? or(
            like(sql`lower(${t.name})`, pattern),
            like(sql`lower(coalesce(${t.dba}, ''))`, pattern),
            like(sql`lower(coalesce(${t.website}, ''))`, pattern),
          )
        : undefined;
      const [{ n }] = (await this.d.h.db
        .select({ n: sql<number>`count(*)` })
        .from(t)
        .where(where)) as [{ n: number }];
      registryTotal = Number(n);
      const rows = await this.d.h.db.select().from(t).where(where).orderBy(asc(t.name)).limit(limit);
      registry = rows.map((r) => ({
        key: r.key,
        source: 'ca_registry' as const,
        region: 'us' as const,
        name: r.name,
        dba: r.dba,
        website: r.website,
        email: r.email,
        rightsUrl: r.rightsUrl,
        country: r.country,
      }));
    }
    const synced = await this.d.meta.get(META_SYNCED);
    const [{ count }] = (await this.d.h.db.select({ count: sql<number>`count(*)` }).from(this.t.brokers)) as [
      { count: number },
    ];
    return {
      brokers: [...curated, ...registry].slice(0, limit),
      total: curated.length + registryTotal,
      registry: {
        enabled: await this.registryEnabled(),
        syncedAt: synced ? Number(synced) : null,
        count: Number(count),
      },
    };
  }

  private async broker(key: string): Promise<Broker | undefined> {
    const cur = this.d.curated.find((b) => b.key === key);
    if (cur) return cur;
    const [r] = await this.d.h.db.select().from(this.t.brokers).where(eq(this.t.brokers.key, key)).limit(1);
    return r ? { ...r, source: 'ca_registry', region: 'us' } : undefined;
  }

  // ---- Requests ----

  async requests(userId: string, now = Date.now()): Promise<BrokerRequest[]> {
    const t = this.t.brokerRequests;
    const rows = await this.d.h.db.select().from(t).where(eq(t.userId, userId)).orderBy(asc(t.followUpAt));
    return rows.map((r) => present(r, now));
  }

  /** Records a request the user just sent (the letter itself is made and sent in the browser). */
  async create(userId: string, b: BrokerRequestCreate, now = Date.now()): Promise<void> {
    const t = this.t.brokerRequests;
    const [{ n }] = (await this.d.h.db
      .select({ n: sql<number>`count(*)` })
      .from(t)
      .where(eq(t.userId, userId))) as [{ n: number }];
    if (Number(n) >= MAX_REQUESTS) throw new HirzError('conflict');
    let name: string;
    let website: string | null;
    if (b.brokerKey) {
      const br = await this.broker(b.brokerKey);
      if (!br) throw new HirzError('not_found');
      name = br.name;
      website = br.website;
    } else {
      name = b.custom!.name;
      website = b.custom!.website?.trim() || null;
    }
    await this.d.h.db.insert(t).values({
      id: newId('brq'),
      userId,
      brokerKey: b.brokerKey ?? null,
      brokerName: name,
      website,
      law: b.law,
      status: 'sent',
      sentAt: now,
      followUpAt: now + REPLY_DAYS[b.law] * DAY,
      createdAt: now,
      updatedAt: now,
    });
  }

  private async owned(userId: string, id: string): Promise<RequestRow> {
    const t = this.t.brokerRequests;
    const [r] = await this.d.h.db
      .select()
      .from(t)
      .where(and(eq(t.userId, userId), eq(t.id, id)))
      .limit(1);
    if (!r) throw new HirzError('not_found');
    return r;
  }

  async update(
    userId: string,
    id: string,
    b: { status?: BrokerRequestStatus; resent?: true },
    now = Date.now(),
  ): Promise<void> {
    const r = await this.owned(userId, id);
    await this.d.h.db
      .update(this.t.brokerRequests)
      .set({
        ...(b.status ? { status: b.status } : {}),
        ...(b.resent
          ? { status: 'sent' as const, sentAt: now, followUpAt: now + REPLY_DAYS[r.law] * DAY }
          : {}),
        updatedAt: now,
      })
      .where(eq(this.t.brokerRequests.id, r.id));
  }

  async remove(userId: string, id: string): Promise<void> {
    const r = await this.owned(userId, id);
    await this.d.h.db.delete(this.t.brokerRequests).where(eq(this.t.brokerRequests.id, r.id));
  }

  async facts(userId: string, now = Date.now()): Promise<BrokerOverdueFact[]> {
    return (await this.requests(userId, now))
      .filter((r) => r.overdue)
      .map((r) => ({ id: r.id, brokerName: r.brokerName, law: r.law, followUpAt: r.followUpAt }));
  }

  async export(userId: string) {
    return this.requests(userId);
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_BROKERS_SYNC]: async () => {
      if (await this.registryEnabled()) await this.sync();
    },
  };

  /** Weekly while the provider is on. */
  readonly schedules: Schedule[] = [
    async (now) =>
      (await this.registryEnabled())
        ? [
            {
              kind: JOB_BROKERS_SYNC,
              payload: {},
              dedupeKey: `${JOB_BROKERS_SYNC}:w${Math.floor(now / (7 * DAY))}`,
            },
          ]
        : [],
  ];
}

function present(r: RequestRow, now: number): BrokerRequest {
  return {
    id: r.id,
    brokerKey: r.brokerKey,
    brokerName: r.brokerName,
    website: r.website,
    law: r.law,
    status: r.status,
    sentAt: r.sentAt,
    followUpAt: r.followUpAt,
    overdue: r.status === 'sent' && now > r.followUpAt,
    updatedAt: r.updatedAt,
  };
}
