import { newId } from '@hirz/db';
import { planWeek } from '@hirz/scoring';
import type { Activity, FindingKind, ScoreHistory, Task, Week } from '@hirz/shared';
import type { TaskRow } from '../repos/findings.ts';
import type { UserRow } from '../repos/users.ts';
import type { Evaluation, FindingsService } from './service.ts';
import { addDays, dailyCounts, localDate, streakWeeks, weekStartOf } from './time.ts';

type User = Pick<UserRow, 'id' | 'dekWrapped' | 'settingsJson' | 'timezone' | 'threatProfile'>;
const DAY = 86_400_000;
const STREAK_LOOKBACK = 400 * DAY;

/** Weekly plan, history, heatmap and streaks (PLAN §8, ADR 0014). */
export class WeekService {
  private readonly f: FindingsService;
  constructor(findings: FindingsService) {
    this.f = findings;
  }
  private get repo() {
    return this.f.d.repo;
  }

  private present(ev: Evaluation, tasks: TaskRow[]): Task[] {
    const rows = new Map(ev.rows.map((r) => [r.id, r]));
    const shown = tasks.filter((t) => rows.has(t.findingId));
    const findings = new Map(
      this.f
        .present(
          ev,
          shown.map((t) => rows.get(t.findingId)!),
        )
        .map((x) => [x.id, x]),
    );
    return shown.map((t) => ({
      id: t.id,
      weekStart: t.weekStart,
      status: t.status,
      effortMinutes: t.effortMinutes,
      riskReduction: t.riskReduction / 100,
      completedAt: t.completedAt,
      rolledOver: t.rolledOver,
      finding: findings.get(t.findingId)!,
    }));
  }

  async streak(user: User, now: number): Promise<number> {
    const done = await this.repo.completedSince(user.id, now - STREAK_LOOKBACK);
    return streakWeeks(
      done.map((d) => d.at),
      now,
      user.timezone,
    );
  }

  /** This week's plan; generated on first read, with rollover (ADR 0014). */
  async week(user: User, now = Date.now()): Promise<Week> {
    const ev = await this.f.evaluate(user, now);
    const weekStart = weekStartOf(localDate(now, user.timezone));
    await this.f.withLock(user.id, async () => {
      const status = new Map(ev.rows.map((r) => [r.id, r.status]));
      let tasks = await this.repo.tasks(user.id);
      // Findings fixed elsewhere (re-import, edits) complete their tasks; ignored ones drop out.
      for (const t of tasks.filter((x) => x.status === 'open')) {
        const s = status.get(t.findingId);
        if (s === 'resolved') await this.repo.updateTask(t.id, { status: 'done', completedAt: now });
        else if (s === 'ignored' || s === undefined) await this.repo.updateTask(t.id, { status: 'skipped' });
      }
      tasks = await this.repo.tasks(user.id);
      if (tasks.some((t) => t.weekStart === weekStart)) return;
      const live = (t: TaskRow) => ['open', 'snoozed'].includes(status.get(t.findingId) ?? '');
      const carried = tasks.filter((t) => t.status === 'open' && t.weekStart < weekStart && live(t));
      for (const t of carried) await this.repo.updateTask(t.id, { weekStart, rolledOver: true });
      const tasked = new Set(tasks.filter((t) => t.status === 'open').map((t) => t.findingId));
      const picks = planWeek(
        ev.input,
        this.f.candidates(ev, tasked),
        carried.map((t) => ({ kind: t.kind as FindingKind })),
      );
      await this.repo.insertTasks(
        picks.map((p, i) => ({
          id: newId('tsk'),
          userId: user.id,
          findingId: p.findingId,
          kind: p.kind,
          effortMinutes: p.effortMinutes,
          riskReduction: Math.round(p.riskReduction * 100),
          weekStart,
          rolledOver: false,
          status: 'open',
          completedAt: null,
          createdAt: now + i, // keeps plan order stable
        })),
      );
    });
    const tasks = (await this.repo.tasks(user.id)).filter((t) => t.weekStart === weekStart);
    // Re-read rows: auto-completion above may not have changed them, but statuses of tasks did.
    return { weekStart, tasks: this.present(ev, tasks), streak: await this.streak(user, now) };
  }

  async updateTask(user: User, task: TaskRow, status: TaskRow['status'], now = Date.now()): Promise<void> {
    await this.repo.updateTask(task.id, { status, completedAt: status === 'done' ? now : null });
    const row = await this.repo.ownedBy(user.id, task.findingId);
    if (!row) return;
    if (status === 'done' && row.status !== 'resolved') await this.f.setStatus(user, row, 'resolved', now);
    if (status !== 'done' && row.status === 'resolved' && row.resolvedBy === 'user')
      await this.f.setStatus(user, row, 'open', now);
  }

  async history(user: User, days: number, now = Date.now()): Promise<ScoreHistory> {
    const today = localDate(now, user.timezone);
    const rows = await this.repo.snapshots(user.id, addDays(today, -days + 1), addDays(today, 1));
    return {
      points: rows.map((r) => ({
        date: r.date,
        total: r.total === null ? null : r.total / 100,
        coverage: r.coverage,
      })),
    };
  }

  async activity(user: User, days: number, now = Date.now()): Promise<Activity> {
    const from = now - (days + 1) * DAY;
    const done = await this.repo.completedSince(user.id, from);
    // A task marked done resolves its finding: count that once.
    const viaTask = new Set(done.map((d) => d.findingId));
    const resolved = (await this.repo.resolvedSince(user.id, from)).filter((r) => !viaTask.has(r.id));
    const events = [...done.map((d) => d.at), ...resolved.map((r) => r.at)];
    return { days: dailyCounts(events, now, user.timezone, days), streak: await this.streak(user, now) };
  }
}
