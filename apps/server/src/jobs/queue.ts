import { and, asc, desc, eq, inArray, lt, lte } from 'drizzle-orm';
import { newId, type HirzDb, type sqliteSchema } from '@hirz/db';

export type JobRow = typeof sqliteSchema.jobs.$inferSelect;
export type JobStatus = JobRow['status'];

export const LEASE_MS = 10 * 60_000;
const BASE_RETRY_MS = 30_000;
const MAX_RETRY_MS = 6 * 3600_000;

export interface EnqueueOptions {
  /** Unique key: a second enqueue with the same key is a no-op (ADR 0010). */
  dedupeKey?: string;
  runAt?: number;
  maxAttempts?: number;
}

/** Retry delay after `attempts` failures: 30 s × 2^(attempts-1), capped at 6 h. */
export const retryDelay = (attempts: number): number =>
  Math.min(BASE_RETRY_MS * 2 ** Math.max(0, attempts - 1), MAX_RETRY_MS);

/** Table-backed queue shared by SQLite and Postgres (ADR 0010). */
export class JobQueue {
  private readonly h: HirzDb;
  private readonly now: () => number;
  constructor(h: HirzDb, now: () => number = Date.now) {
    this.h = h;
    this.now = now;
  }
  private get t() {
    return this.h.t.jobs;
  }

  /** Returns the new job id, or undefined when the dedupe key already exists. */
  async enqueue(
    kind: string,
    payload: Record<string, unknown>,
    opts: EnqueueOptions = {},
  ): Promise<string | undefined> {
    const now = this.now();
    const id = newId('job');
    const rows = await this.h.db
      .insert(this.t)
      .values({
        id,
        kind,
        dedupeKey: opts.dedupeKey ?? null,
        payload,
        status: 'queued',
        runAt: opts.runAt ?? now,
        attempts: 0,
        maxAttempts: opts.maxAttempts ?? 5,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: this.t.id });
    return rows[0]?.id;
  }

  /** Atomically claim the oldest due job. Compare-and-set on status, so concurrent workers can't share one. */
  async claim(workerId: string, kinds?: string[]): Promise<JobRow | undefined> {
    const t = this.t;
    const now = this.now();
    for (let tries = 0; tries < 5; tries++) {
      const conds = [eq(t.status, 'queued'), lte(t.runAt, now)];
      if (kinds) conds.push(inArray(t.kind, kinds));
      const [candidate] = await this.h.db
        .select({ id: t.id })
        .from(t)
        .where(and(...conds))
        .orderBy(asc(t.runAt))
        .limit(1);
      if (!candidate) return undefined;
      const [won] = await this.h.db
        .update(t)
        .set({ status: 'running', lockedAt: now, lockedBy: workerId })
        .where(and(eq(t.id, candidate.id), eq(t.status, 'queued')))
        .returning();
      if (won) return won;
    }
    return undefined;
  }

  async complete(id: string): Promise<void> {
    await this.h.db
      .update(this.t)
      .set({ status: 'done', finishedAt: this.now(), lockedAt: null, lockedBy: null, lastError: null })
      .where(eq(this.t.id, id));
  }

  /**
   * Record a failure. Re-queues with backoff (or at `retryAt`), or marks the job dead when attempts are
   * exhausted or `permanent` is set. `code` must be a short error code, never a message with data in it.
   */
  async fail(
    job: JobRow,
    code: string,
    opts: { retryAt?: number; permanent?: boolean } = {},
  ): Promise<JobStatus> {
    const attempts = job.attempts + 1;
    const dead = opts.permanent || attempts >= job.maxAttempts;
    const now = this.now();
    await this.h.db
      .update(this.t)
      .set({
        status: dead ? 'dead' : 'queued',
        attempts,
        lastError: code.slice(0, 64),
        runAt: dead ? job.runAt : (opts.retryAt ?? now + retryDelay(attempts)),
        lockedAt: null,
        lockedBy: null,
        finishedAt: dead ? now : null,
      })
      .where(eq(this.t.id, job.id));
    return dead ? 'dead' : 'queued';
  }

  /** Put jobs whose worker died (lease expired) back in the queue. */
  async recoverStale(): Promise<number> {
    const rows = await this.h.db
      .update(this.t)
      .set({ status: 'queued', lockedAt: null, lockedBy: null })
      .where(and(eq(this.t.status, 'running'), lt(this.t.lockedAt, this.now() - LEASE_MS)))
      .returning({ id: this.t.id });
    return rows.length;
  }

  /** Admin retry of a dead job (ADR 0010). */
  async retry(id: string): Promise<boolean> {
    const rows = await this.h.db
      .update(this.t)
      .set({ status: 'queued', attempts: 0, runAt: this.now(), finishedAt: null })
      .where(and(eq(this.t.id, id), eq(this.t.status, 'dead')))
      .returning({ id: this.t.id });
    return rows.length > 0;
  }

  async get(id: string): Promise<JobRow | undefined> {
    const [row] = await this.h.db.select().from(this.t).where(eq(this.t.id, id)).limit(1);
    return row;
  }

  async list(opts: { status?: JobStatus; limit?: number } = {}): Promise<JobRow[]> {
    const q = this.h.db.select().from(this.t);
    return (opts.status ? q.where(eq(this.t.status, opts.status)) : q)
      .orderBy(desc(this.t.createdAt))
      .limit(opts.limit ?? 100);
  }

  async purgeDone(olderThanMs = 30 * 86400_000): Promise<void> {
    await this.h.db
      .delete(this.t)
      .where(and(eq(this.t.status, 'done'), lt(this.t.finishedAt, this.now() - olderThanMs)));
  }
}
