import type { NotifyEvent } from '@hirz/shared';
import type { FindingsService } from '../findings/service.ts';
import { addDays, localDate, weekStartOf } from '../findings/time.ts';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import type { FindingsRepo } from '../repos/findings.ts';
import type { NotificationsRepo } from '../repos/notifications.ts';
import type { UsersRepo } from '../repos/users.ts';
import { localSeconds } from './messages.ts';
import type { NotifyRefs } from './service.ts';

/** Weekly digest (ADR 0016 amendment): numbers only, Monday from 09:00 local time, opt-in per channel. */

export const JOB_DIGEST = 'digest';
const SEND_FROM = 9 * 3600;

export interface DigestDeps {
  channels: NotificationsRepo;
  users: UsersRepo;
  findings: FindingsService;
  findingsRepo: FindingsRepo;
  notify: (userId: string, event: NotifyEvent, refs: NotifyRefs, key: string) => Promise<number>;
}

export interface DigestNumbers {
  score: number | null;
  /** Change since the snapshot a week earlier; null when either is missing. */
  delta: number | null;
  open: number;
  /** Findings first seen in the last 7 days. */
  fresh: number;
}

export class DigestService {
  private readonly d: DigestDeps;
  constructor(d: DigestDeps) {
    this.d = d;
  }

  async numbers(userId: string, now = Date.now()): Promise<DigestNumbers | null> {
    const user = await this.d.users.byId(userId);
    if (!user) return null;
    const ev = await this.d.findings.evaluate(user, now);
    const s = this.d.findings.score(ev);
    const score = s.total === null ? null : Math.round(s.total);
    const today = localDate(now, user.timezone);
    const weekAgo = addDays(today, -7);
    const [past] = await this.d.findingsRepo.snapshots(user.id, weekAgo, weekAgo);
    const pastScore = past?.total === null || past?.total === undefined ? null : Math.round(past.total / 100);
    const open = ev.rows.filter((r) => r.status === 'open');
    return {
      score,
      delta: score !== null && pastScore !== null ? score - pastScore : null,
      open: open.length,
      fresh: open.filter((r) => now - r.firstSeen <= 7 * 86_400_000).length,
    };
  }

  async send(userId: string, weekKey: string, now = Date.now()): Promise<number> {
    const n = await this.numbers(userId, now);
    if (!n) return 0;
    return this.d.notify(userId, 'digest', { digest: n }, `digest:${userId}:${weekKey}`);
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_DIGEST]: async (job) => {
      const { userId, week } = job.payload as { userId?: unknown; week?: unknown };
      if (typeof userId === 'string' && typeof week === 'string') await this.send(userId, week);
    },
  };

  /** Every minute: users with a digest channel whose local time is Monday ≥ 09:00 (dedupe per week). */
  readonly schedules: Schedule[] = [
    async (now) => {
      const owners = new Set(
        (await this.d.channels.all())
          .filter((c) => c.enabled && c.ownerType === 'user' && (c.routes ?? []).includes('digest'))
          .map((c) => c.ownerId),
      );
      const out = [];
      for (const id of owners) {
        const u = await this.d.users.byId(id);
        if (!u) continue;
        const today = localDate(now, u.timezone);
        if (weekStartOf(today) !== today || localSeconds(now, u.timezone) < SEND_FROM) continue;
        out.push({
          kind: JOB_DIGEST,
          payload: { userId: id, week: today },
          dedupeKey: `${JOB_DIGEST}:${id}:${today}`,
        });
      }
      return out;
    },
  ];
}
