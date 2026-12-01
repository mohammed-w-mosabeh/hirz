import { and, eq, isNotNull } from 'drizzle-orm';
import type { HirzDb } from '@hirz/db';
import { ACHIEVEMENTS, type AchievementKey, type AchievementList, type ProgramCheck } from '@hirz/shared';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import type { UserRow } from '../repos/users.ts';

export const JOB_ACHIEVEMENTS = 'achievements';
const DAY = 86_400_000;
const COUNTED = new Set(['open', 'snoozed']);

/** What the rules read; gathered by the caller from the user's own data. */
export interface AchievementFacts {
  imports: number;
  /** Findings still counted against the score (open or snoozed). */
  findings: { kind: string; tier: string; status: string }[];
  criticalAccounts: number;
  total: number | null;
  streak: number;
  checks: Pick<
    Record<ProgramCheck, boolean>,
    'drill_done' | 'device_added' | 'broker_request' | 'household_members'
  >;
  programsCompleted: number;
  programsTotal: number;
}

/** Which badges the facts earn right now (pure; ADR 0036). */
export function earned(f: AchievementFacts): Set<AchievementKey> {
  const open = f.findings.filter((x) => COUNTED.has(x.status));
  const none = (...kinds: string[]) => !open.some((x) => kinds.includes(x.kind));
  const crit = f.criticalAccounts > 0;
  const rules: Record<AchievementKey, boolean> = {
    first_import: f.imports > 0,
    unique_passwords: f.imports > 0 && none('pw_reused'),
    critical_2fa: crit && !open.some((x) => x.kind === 'twofa_missing' && x.tier === 'critical'),
    phishing_resistant: crit && none('crit_phishing_resistant'),
    recovery_ready: crit && none('crit_recovery_codes', 'crit_recovery_contact'),
    first_drill: f.checks.drill_done,
    device_secured: f.checks.device_added,
    broker_request: f.checks.broker_request,
    family: f.checks.household_members,
    score_70: (f.total ?? 0) >= 70,
    score_90: (f.total ?? 0) >= 90,
    streak_4: f.streak >= 4,
    first_program: f.programsCompleted > 0,
    all_programs: f.programsTotal > 0 && f.programsCompleted >= f.programsTotal,
  };
  return new Set(ACHIEVEMENTS.filter((k) => rules[k]));
}

export const achievementsEnabled = (u: Pick<UserRow, 'settingsJson'>): boolean =>
  u.settingsJson.achievements !== false;

/** Achievements / badges, opt-out (PLAN §2.4, ADR 0036). Earned once, kept with the date. */
export class AchievementService {
  private readonly d: {
    h: HirzDb;
    users: {
      byId(id: string): Promise<UserRow | undefined>;
      update(id: string, p: { settingsJson: Record<string, unknown> }): Promise<void>;
    };
    facts: (user: UserRow, now: number) => Promise<AchievementFacts>;
    programsTotal: number;
  };
  constructor(deps: AchievementService['d']) {
    this.d = deps;
  }
  private get t() {
    return this.d.h.t.achievements;
  }

  private async award(userId: string, keys: Iterable<AchievementKey>, now: number): Promise<void> {
    const values = [...keys].map((key) => ({ userId, key, earnedAt: now }));
    if (values.length) await this.d.h.db.insert(this.t).values(values).onConflictDoNothing();
  }

  /** Evaluate the rules and keep any newly earned badge. Does nothing when the user opted out. */
  async refresh(userId: string, now = Date.now()): Promise<void> {
    const user = await this.d.users.byId(userId);
    if (!user || !achievementsEnabled(user)) return;
    await this.award(userId, earned(await this.d.facts(user, now)), now);
  }

  /** Program completion hook (ADR 0035): cheap, reads only the enrolment table. */
  async programCompleted(userId: string, now = Date.now()): Promise<void> {
    const user = await this.d.users.byId(userId);
    if (!user || !achievementsEnabled(user)) return;
    const pe = this.d.h.t.programEnrollments;
    const done = await this.d.h.db
      .select({ k: pe.programKey })
      .from(pe)
      .where(and(eq(pe.userId, userId), isNotNull(pe.completedAt)));
    const keys: AchievementKey[] = done.length ? ['first_program'] : [];
    if (this.d.programsTotal > 0 && done.length >= this.d.programsTotal) keys.push('all_programs');
    await this.award(userId, keys, now);
  }

  async list(userId: string, now = Date.now()): Promise<AchievementList> {
    await this.refresh(userId, now);
    const user = await this.d.users.byId(userId);
    const rows = new Map(
      (await this.d.h.db.select().from(this.t).where(eq(this.t.userId, userId))).map((r) => [
        r.key,
        r.earnedAt,
      ]),
    );
    return {
      enabled: !!user && achievementsEnabled(user),
      achievements: ACHIEVEMENTS.map((key) => ({ key, earnedAt: rows.get(key) ?? null })),
    };
  }

  /** Opting out keeps what was earned (opting back in shows it again); nothing new is awarded meanwhile. */
  async setEnabled(userId: string, enabled: boolean): Promise<void> {
    const user = await this.d.users.byId(userId);
    if (!user) return;
    await this.d.users.update(userId, { settingsJson: { ...user.settingsJson, achievements: enabled } });
  }

  async export(userId: string) {
    const rows = await this.d.h.db.select().from(this.t).where(eq(this.t.userId, userId));
    return rows.map(({ userId: _u, ...r }) => r);
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_ACHIEVEMENTS]: async () => {
      for (const { id } of await this.d.h.db.select({ id: this.d.h.t.users.id }).from(this.d.h.t.users))
        await this.refresh(id);
    },
  };

  /** Nightly, after the 02:00 score snapshot, so badges carry the day they were reached. */
  readonly schedules: Schedule[] = [
    async (now) => [
      {
        kind: JOB_ACHIEVEMENTS,
        payload: {},
        dedupeKey: `${JOB_ACHIEVEMENTS}:${new Date(now).toISOString().slice(0, 10)}`,
        runAt: Math.floor(now / DAY) * DAY + 2.5 * 3_600_000,
      },
    ],
  ];
}
