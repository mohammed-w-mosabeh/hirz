import { randomUUID } from 'node:crypto';
import type { JobQueue, JobRow } from './queue.ts';

/** Typed job failure. `code` is stored and shown to admins, so it is a short code, never data. */
export class JobError extends Error {
  readonly code: string;
  readonly retryAt: number | undefined;
  readonly permanent: boolean;
  constructor(code: string, opts: { retryAt?: number; permanent?: boolean } = {}) {
    super(`job failed: ${code}`);
    this.name = 'JobError';
    this.code = code;
    this.retryAt = opts.retryAt;
    this.permanent = opts.permanent ?? false;
  }
}

export type JobHandler = (job: JobRow) => Promise<void>;

/** Something that should be queued now, typically recurring work (ADR 0010). */
export interface PlannedJob {
  kind: string;
  payload: Record<string, unknown>;
  dedupeKey: string;
  runAt?: number;
}
export type Schedule = (now: number) => Promise<PlannedJob[]>;

export interface WorkerLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface WorkerOptions {
  queue: JobQueue;
  handlers: Record<string, JobHandler>;
  schedules?: Schedule[];
  log?: WorkerLogger;
  pollMs?: number;
  scheduleMs?: number;
  now?: () => number;
}

/** In-process worker: runs due jobs one at a time and enqueues scheduled work every minute. */
export class Worker {
  readonly id = `w_${randomUUID().slice(0, 8)}`;
  private readonly o: Required<Omit<WorkerOptions, 'log'>> & { log?: WorkerLogger };
  private timers: NodeJS.Timeout[] = [];
  private draining: Promise<void> | undefined;
  private stopped = true;

  constructor(opts: WorkerOptions) {
    this.o = { schedules: [], pollMs: 5_000, scheduleMs: 60_000, now: Date.now, ...opts };
  }

  setLogger(log: WorkerLogger): void {
    this.o.log = log;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const poll = setInterval(() => void this.drain(), this.o.pollMs);
    const sched = setInterval(() => void this.schedule().then(() => this.drain()), this.o.scheduleMs);
    poll.unref();
    sched.unref();
    this.timers = [poll, sched];
    void this.schedule().then(() => this.drain());
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    await this.draining;
  }

  /** Enqueue everything the schedules plan for now. Idempotent through dedupe keys. */
  async schedule(): Promise<number> {
    let n = 0;
    for (const s of this.o.schedules) {
      try {
        for (const p of await s(this.o.now())) {
          if (await this.o.queue.enqueue(p.kind, p.payload, { dedupeKey: p.dedupeKey, runAt: p.runAt })) n++;
        }
      } catch (e) {
        this.o.log?.error({ err: errName(e) }, 'schedule failed');
      }
    }
    return n;
  }

  private manual = false;

  /** Run due jobs until none are left (or the worker stops). Concurrent calls share one drain. */
  drain(): Promise<void> {
    this.draining ??= (async () => {
      try {
        await this.o.queue.recoverStale();
        while (!this.stopped || this.manual) {
          const job = await this.o.queue.claim(this.id, Object.keys(this.o.handlers));
          if (!job) break;
          await this.run(job);
        }
      } finally {
        this.draining = undefined;
      }
    })();
    return this.draining;
  }

  /** Run every due job now without starting timers (tests, CLI). */
  async runDue(): Promise<void> {
    await this.draining;
    this.manual = true;
    try {
      await this.drain();
    } finally {
      this.manual = false;
    }
  }

  private async run(job: JobRow): Promise<void> {
    const handler = this.o.handlers[job.kind]!;
    const started = this.o.now();
    try {
      await handler(job);
      await this.o.queue.complete(job.id);
      this.o.log?.info({ job: job.id, kind: job.kind, ms: this.o.now() - started }, 'job done');
    } catch (e) {
      const je = e instanceof JobError ? e : new JobError('internal');
      const status = await this.o.queue.fail(job, je.code, { retryAt: je.retryAt, permanent: je.permanent });
      // Only the code and the error class: messages may contain data from upstream.
      const log = status === 'dead' ? this.o.log?.error : this.o.log?.warn;
      log?.call(
        this.o.log,
        { job: job.id, kind: job.kind, code: je.code, err: errName(e), status },
        'job failed',
      );
    }
  }
}

const errName = (e: unknown) => (e instanceof Error ? e.name : typeof e);
