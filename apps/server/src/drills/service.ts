import { newId } from '@hirz/db';
import {
  DRILL_ITEMS,
  DRILL_MONTHS,
  HirzError,
  type Account,
  type Drill,
  type DrillAnswers,
  type DrillItem,
  type DrillList,
} from '@hirz/shared';
import type { AccountService } from '../accounts/service.ts';
import type { JobHandler, Schedule } from '../jobs/worker.ts';
import type { AccountsRepo } from '../repos/accounts.ts';
import type { DrillRow, DrillsRepo } from '../repos/drills.ts';
import type { UserRow, UsersRepo } from '../repos/users.ts';

export const JOB_DRILL_SCHEDULER = 'drill-scheduler';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const HISTORY = 50;

type User = Pick<UserRow, 'id' | 'dekWrapped' | 'settingsJson'>;

export interface DrillServiceDeps {
  drills: DrillsRepo;
  accounts: AccountService;
  accountsRepo: AccountsRepo;
  users: UsersRepo;
  userIds: () => Promise<string[]>;
}

/** The drill interval in months (user setting, ADR 0022). */
export function drillMonths(u: Pick<UserRow, 'settingsJson'>): number {
  const v = u.settingsJson.drillMonths;
  return typeof v === 'number' && Number.isInteger(v) && v >= DRILL_MONTHS.min && v <= DRILL_MONTHS.max
    ? v
    : DRILL_MONTHS.default;
}

/** Calendar months later, in UTC; the day is clamped to the target month's length. */
export function addMonths(ms: number, months: number): number {
  const d = new Date(ms);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}

/** What a drill can check on this account now (ADR 0022). */
export function drillItems(a: Pick<Account, 'recovery' | 'keyIds'>): DrillItem[] {
  return DRILL_ITEMS.filter((i) =>
    i === 'codes'
      ? a.recovery.codesStored
      : i === 'contact'
        ? !!(a.recovery.emailIdentityId || a.recovery.phoneIdentityId)
        : a.keyIds.length > 0,
  );
}

const eligible = (a: Account) => a.status === 'active' && a.tier === 'critical' && drillItems(a).length > 0;
const failed = (r: DrillRow) => Object.values(r.result?.items ?? {}).includes('failed');

/** Recovery fire drills (PLAN §2.3, ADR 0022). */
export class DrillService {
  private readonly d: DrillServiceDeps;
  constructor(deps: DrillServiceDeps) {
    this.d = deps;
  }

  /**
   * Make sure every eligible account has one pending drill and nothing else does. Idempotent.
   * Returns the accounts and the drill rows as they are afterwards.
   */
  async ensure(user: User, now = Date.now()): Promise<{ accounts: Map<string, Account>; rows: DrillRow[] }> {
    const { accounts } = await this.d.accounts.list(user, { withPrivate: false });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const rows = await this.d.drills.forUser(user.id);
    const months = drillMonths(user);
    const pending = new Map<string, DrillRow>();
    const lastDone = new Map<string, DrillRow>();
    const extra: string[] = [];
    for (const r of rows) {
      if (r.completedAt === null) {
        if (pending.has(r.accountId)) extra.push(r.id);
        else pending.set(r.accountId, r);
      } else {
        const cur = lastDone.get(r.accountId);
        if (!cur || r.completedAt > cur.completedAt!) lastDone.set(r.accountId, r);
      }
    }
    const stale = [...pending.values()].filter((r) => {
      const a = byId.get(r.accountId);
      return !a || !eligible(a);
    });
    const fresh: DrillRow[] = accounts
      .filter((a) => eligible(a) && !pending.has(a.id))
      .map((a) => {
        const done = lastDone.get(a.id);
        return {
          id: newId('drl'),
          userId: user.id,
          accountId: a.id,
          dueAt: done ? addMonths(done.completedAt!, months) : now,
          completedAt: null,
          result: null,
          createdAt: now,
        };
      });
    const drop = [...extra, ...stale.map((r) => r.id)];
    await this.d.drills.delete(drop);
    await this.d.drills.insert(fresh);
    const gone = new Set(drop);
    return { accounts: byId, rows: [...fresh, ...rows.filter((r) => !gone.has(r.id))] };
  }

  private present(r: DrillRow, a: Account | undefined): Drill {
    const answers = (r.result?.items ?? {}) as DrillAnswers;
    return {
      id: r.id,
      accountId: r.accountId,
      dueAt: r.dueAt,
      completedAt: r.completedAt,
      status: r.completedAt === null ? 'pending' : failed(r) ? 'failed' : 'passed',
      items:
        r.completedAt === null
          ? a
            ? drillItems(a)
            : []
          : DRILL_ITEMS.filter((i) => answers[i] !== undefined),
      answers,
    };
  }

  async list(user: User, now = Date.now()): Promise<DrillList> {
    const { accounts, rows } = await this.ensure(user, now);
    return {
      months: drillMonths(user),
      pending: rows
        .filter((r) => r.completedAt === null)
        .sort((x, y) => x.dueAt - y.dueAt || x.id.localeCompare(y.id))
        .map((r) => this.present(r, accounts.get(r.accountId))),
      history: rows
        .filter((r) => r.completedAt !== null)
        .sort((x, y) => y.completedAt! - x.completedAt!)
        .slice(0, HISTORY)
        .map((r) => this.present(r, accounts.get(r.accountId))),
    };
  }

  /** Record the answers. Every applicable item needs one, and at least one must not be skipped. */
  async complete(user: User, id: string, answers: DrillAnswers, now = Date.now()): Promise<Drill> {
    const { accounts } = await this.ensure(user, now);
    const row = await this.d.drills.ownedBy(user.id, id);
    if (!row) throw new HirzError('not_found');
    if (row.completedAt !== null) throw new HirzError('conflict');
    const a = accounts.get(row.accountId);
    if (!a) throw new HirzError('not_found');
    const items = drillItems(a);
    const given = Object.keys(answers) as DrillItem[];
    if (
      given.some((i) => !items.includes(i)) ||
      items.some((i) => answers[i] === undefined) ||
      items.every((i) => answers[i] === 'skipped')
    )
      throw new HirzError('validation');
    const result = { items: Object.fromEntries(items.map((i) => [i, answers[i]!])) };
    await this.d.drills.update(row.id, { completedAt: now, result });
    await this.d.accountsRepo.update(a.id, { lastReviewedAt: now });
    await this.d.drills.insert([
      {
        id: newId('drl'),
        userId: user.id,
        accountId: a.id,
        dueAt: addMonths(now, drillMonths(user)),
        completedAt: null,
        result: null,
        createdAt: now,
      },
    ]);
    return this.present({ ...row, completedAt: now, result }, a);
  }

  /** New interval: pending drills of accounts drilled before move to the new due date. */
  async setMonths(user: User, months: number, now = Date.now()): Promise<DrillList> {
    const settingsJson = { ...user.settingsJson, drillMonths: months };
    await this.d.users.update(user.id, { settingsJson });
    const next = { ...user, settingsJson };
    const { rows } = await this.ensure(next, now);
    const lastDone = new Map<string, number>();
    for (const r of rows)
      if (r.completedAt !== null && r.completedAt > (lastDone.get(r.accountId) ?? 0))
        lastDone.set(r.accountId, r.completedAt);
    for (const r of rows) {
      const done = lastDone.get(r.accountId);
      if (r.completedAt === null && done !== undefined) {
        const dueAt = addMonths(done, months);
        if (dueAt !== r.dueAt) await this.d.drills.update(r.id, { dueAt });
      }
    }
    return this.list(next, now);
  }

  /** Per-account facts for the findings engine. */
  async facts(
    user: User,
    now = Date.now(),
  ): Promise<Map<string, { dueAt: number | null; lastFailedAt: number | null }>> {
    const { rows } = await this.ensure(user, now);
    const out = new Map<string, { dueAt: number | null; lastFailedAt: number | null; lastAt: number }>();
    for (const r of rows) {
      const cur = out.get(r.accountId) ?? { dueAt: null, lastFailedAt: null, lastAt: 0 };
      if (r.completedAt === null) cur.dueAt = r.dueAt;
      else if (r.completedAt > cur.lastAt) {
        cur.lastAt = r.completedAt;
        cur.lastFailedAt = failed(r) ? r.completedAt : null;
      }
      out.set(r.accountId, cur);
    }
    return new Map([...out].map(([k, { dueAt, lastFailedAt }]) => [k, { dueAt, lastFailedAt }]));
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_DRILL_SCHEDULER]: async () => {
      for (const id of await this.d.userIds()) {
        const user = await this.d.users.byId(id);
        if (user) await this.ensure(user);
      }
    },
  };

  /** Daily at 03:00 UTC. */
  readonly schedules: Schedule[] = [
    async (now) => [
      {
        kind: JOB_DRILL_SCHEDULER,
        payload: {},
        dedupeKey: `${JOB_DRILL_SCHEDULER}:${new Date(now).toISOString().slice(0, 10)}`,
        runAt: Math.floor(now / DAY) * DAY + 3 * HOUR,
      },
    ],
  ];
}
