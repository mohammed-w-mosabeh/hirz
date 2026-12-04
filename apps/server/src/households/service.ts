import { newId } from '@hirz/db';
import {
  HirzError,
  type Household,
  type HouseholdRole,
  type Invite,
  type Member,
  type MemberSummary,
} from '@hirz/shared';
import type { CredentialsRepo } from '../repos/credentials.ts';
import type { FindingsRepo } from '../repos/findings.ts';
import type { HouseholdRow, HouseholdsRepo, InviteRow, MemberRow } from '../repos/households.ts';
import type { UserRow, UsersRepo } from '../repos/users.ts';
import type { VaultRepo } from '../repos/vault.ts';
import type { AccountsRepo } from '../repos/accounts.ts';
import type { FindingsService } from '../findings/service.ts';
import type { WeekService } from '../findings/week.ts';
import { localDate } from '../findings/time.ts';
import type { JobHandler, Schedule } from '../jobs/worker.ts';

export const JOB_HOUSEHOLD_SNAPSHOT = 'household-score-snapshot';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const COUNTED = new Set(['open', 'snoozed']);

export interface HouseholdDeps {
  repo: HouseholdsRepo;
  users: UsersRepo;
  credentials: CredentialsRepo;
  findings: FindingsService;
  findingsRepo: FindingsRepo;
  week: WeekService;
  vault: VaultRepo;
  accounts: AccountsRepo;
  /** MSP mode (ADR 0046): the provider's name while it is on, else null. */
  mspProvider?: () => Promise<string | null>;
}

export interface Membership {
  household: HouseholdRow;
  me: MemberRow;
}

/** Household rules (ADR 0019): membership checks, scores and what admins may see. */
export class HouseholdService {
  readonly d: HouseholdDeps;
  constructor(deps: HouseholdDeps) {
    this.d = deps;
  }

  async membershipOf(userId: string): Promise<Membership | undefined> {
    const me = await this.d.repo.membership(userId);
    if (!me) return undefined;
    const household = await this.d.repo.byId(me.householdId);
    return household ? { household, me } : undefined;
  }

  /** The caller's household or `not_found`; with `admin`, also requires the household admin role. */
  async require(userId: string, opts: { admin?: boolean } = {}): Promise<Membership> {
    const m = await this.membershipOf(userId);
    if (!m) throw new HirzError('not_found', 'not in a household');
    if (opts.admin && m.me.role !== 'admin') throw new HirzError('forbidden');
    return m;
  }

  /** A member of the caller's household (never another household's). */
  async memberOf(m: Membership, userId: string): Promise<MemberRow> {
    const row = await this.d.repo.membership(userId);
    if (!row || row.householdId !== m.household.id) throw new HirzError('not_found');
    return row;
  }

  /** Refuse anything that would leave the household without an admin. */
  async assertKeepsAdmin(householdId: string, losing: string): Promise<void> {
    const admins = (await this.d.repo.members(householdId)).filter((x) => x.role === 'admin');
    if (admins.length === 1 && admins[0]!.userId === losing) throw new HirzError('household_last_admin');
  }

  async create(user: UserRow, name: string, now = Date.now()): Promise<HouseholdRow> {
    if (user.role !== 'admin') throw new HirzError('forbidden', 'only the instance admin creates households');
    if (await this.d.repo.membership(user.id)) throw new HirzError('already_in_household');
    const row: HouseholdRow = {
      id: newId('hh'),
      name,
      hrkRotationRecommended: false,
      createdBy: user.id,
      createdAt: now,
      mspSharedAt: null,
      mspSharedBy: null,
    };
    await this.d.repo.insert(row);
    await this.join(row.id, user.id, 'admin', now);
    return row;
  }

  async join(householdId: string, userId: string, role: HouseholdRole, now = Date.now()): Promise<void> {
    await this.d.repo.addMember({
      householdId,
      userId,
      role,
      shareDetails: false,
      boxPublicKey: null,
      hrkWrapped: null,
      joinedAt: now,
    });
  }

  /** Current total (0..100) or null. Evaluating also refreshes today's snapshot. */
  async scoreOf(user: UserRow): Promise<number | null> {
    const total = this.d.findings.score(await this.d.findings.evaluate(user)).total;
    return total === null ? null : Math.round(total * 10) / 10;
  }

  async toMember(row: MemberRow): Promise<Member | undefined> {
    const user = await this.d.users.byId(row.userId);
    if (!user) return undefined;
    return {
      userId: row.userId,
      displayName: user.displayName,
      role: row.role,
      shareDetails: row.shareDetails,
      joinedAt: row.joinedAt,
      active: await this.d.credentials.hasUsableCredential(row.userId),
      boxPublicKey: row.boxPublicKey,
      hasHrk: !!row.hrkWrapped,
      score: await this.scoreOf(user),
    };
  }

  static aggregate(scores: (number | null)[]): Household['score'] {
    const known = scores.filter((s): s is number => s !== null);
    return {
      total: known.length ? Math.round((known.reduce((a, b) => a + b, 0) / known.length) * 10) / 10 : null,
      coverage: scores.length ? Math.round((known.length / scores.length) * 100) : 0,
    };
  }

  static toInvite(row: InviteRow): Invite {
    return {
      id: row.id,
      role: row.role,
      nameHint: row.nameHint,
      emailed: !!row.emailEnc,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    };
  }

  async view(m: Membership, now = Date.now()): Promise<Household> {
    const members = (
      await Promise.all((await this.d.repo.members(m.household.id)).map((r) => this.toMember(r)))
    ).filter((x): x is Member => !!x);
    const isAdmin = m.me.role === 'admin';
    return {
      id: m.household.id,
      name: m.household.name,
      myRole: m.me.role,
      myShareDetails: m.me.shareDetails,
      myBoxPublicKey: m.me.boxPublicKey,
      mySealedHrk: m.me.hrkWrapped,
      myUntaggedEntries: m.me.hrkWrapped
        ? (await this.d.vault.mergedEntries(m.me.userId)).merged.filter(
            (e) => e.reuseGroup && !e.householdReuseTag,
          ).length
        : 0,
      hrkRotationRecommended: m.household.hrkRotationRecommended,
      // Members see who is in the household and their roles; scores only for admins (ADR 0019).
      members: isAdmin
        ? members
        : members.map((x) => ({ ...x, score: x.userId === m.me.userId ? x.score : null })),
      invites: isAdmin
        ? (await this.d.repo.pendingInvites(m.household.id, now)).map(HouseholdService.toInvite)
        : [],
      msp: await this.mspState(m.household),
      score: HouseholdService.aggregate(members.map((x) => x.score)),
    };
  }

  private async mspState(hh: HouseholdRow): Promise<Household['msp']> {
    const provider = (await this.d.mspProvider?.()) ?? null;
    return provider === null ? null : { provider, sharedAt: hh.mspSharedAt ?? null };
  }

  /** What a household admin may see about one member (ADR 0019 table). */
  async summary(m: Membership, target: MemberRow): Promise<MemberSummary> {
    const user = await this.d.users.byId(target.userId);
    const member = await this.toMember(target);
    if (!user || !member) throw new HirzError('not_found');
    const detailed = target.role === 'dependent' || target.shareDetails;
    const F = this.d.findings;
    const ev = await F.evaluate(user);
    const s = F.score(ev);
    const counted = ev.rows.filter((r) => COUNTED.has(r.status));
    const counts = new Map<string, MemberSummary['counts'][number]>();
    for (const r of counted) {
      const sev = Math.round(r.severity / 100) / 10;
      const key = `${r.kind}|${sev}`;
      const c = counts.get(key) ?? {
        kind: r.kind as MemberSummary['counts'][number]['kind'],
        severity: sev,
        count: 0,
      };
      c.count++;
      counts.set(key, c);
    }
    const week = await this.d.week.week(user);
    // Never pass reuse tags along, even in detailed views.
    const scrub = <T extends { details: Record<string, unknown> }>(f: T): T => {
      const { group: _g, ...details } = f.details;
      return { ...f, details: details as T['details'] };
    };
    return {
      member,
      detailed,
      score: {
        total: s.total,
        coverage: s.coverage,
        pillars: s.pillars.map((p) => ({ pillar: p.pillar, score: p.score })),
      },
      counts: [...counts.values()].sort((a, b) => b.severity - a.severity || b.count - a.count),
      tasks: week.tasks.map((t) => ({ kind: t.finding.kind, status: t.status })),
      findings: detailed ? F.present(ev, counted).map(scrub) : null,
      week: detailed ? week.tasks.map((t) => ({ ...t, finding: scrub(t.finding) })) : null,
    };
  }

  /** Delete the user's membership and everything household-specific about them. */
  async leave(m: Membership, userId: string): Promise<void> {
    const all = await this.d.repo.members(m.household.id);
    // The last remaining member may always go; the household goes with them.
    if (all.length > 1) await this.assertKeepsAdmin(m.household.id, userId);
    const leaving = all.find((x) => x.userId === userId);
    await this.d.repo.removeMember(userId);
    await this.d.vault.clearHouseholdTags([userId]);
    await this.d.accounts.unshareFor(userId);
    const left = await this.d.repo.members(m.household.id);
    if (left.length === 0) await this.d.repo.delete(m.household.id);
    // They knew the HRK (ADR 0019): recommend rotation for the remaining members.
    else if (leaving?.hrkWrapped) {
      await this.d.repo.update(m.household.id, { hrkRotationRecommended: true });
      await this.forgetIfNoHolder(m.household.id);
    }
  }

  // ---- HRK distribution (ADR 0019). The server only stores opaque client-made values. ----

  /** Publish the caller's X25519 public key. A new key can't open the old wrap, so the wrap goes. */
  async setBoxKey(m: Membership, publicKey: string): Promise<void> {
    if (m.me.boxPublicKey === publicKey) return;
    await this.d.repo.updateMember(m.me.userId, { boxPublicKey: publicKey, hrkWrapped: null });
    if (m.me.hrkWrapped) await this.forgetIfNoHolder(m.household.id);
  }

  /** Nobody can open the HRK any more: its tags can never match new ones, so drop them all. */
  private async forgetIfNoHolder(householdId: string): Promise<void> {
    const members = await this.d.repo.members(householdId);
    if (members.some((x) => x.hrkWrapped)) return;
    await this.d.vault.clearHouseholdTags(members.map((x) => x.userId));
  }

  /**
   * Store a sealed HRK for a member. Only household admins seal. The first HRK must be sealed by an
   * admin to themselves; after that only admins who already hold it can hand it on. `forKey` must be
   * the target's current public key, so a key change in between can't leave an unopenable wrap.
   */
  async setHrk(m: Membership, target: MemberRow, sealed: string, forKey: string): Promise<void> {
    if (m.me.role !== 'admin') throw new HirzError('forbidden');
    if (!target.boxPublicKey || target.boxPublicKey !== forKey)
      throw new HirzError('conflict', 'member key changed; reload');
    const members = await this.d.repo.members(m.household.id);
    const anyHolder = members.some((x) => x.hrkWrapped);
    if (anyHolder && !m.me.hrkWrapped) throw new HirzError('conflict', 'you do not hold the household key');
    if (!anyHolder && target.userId !== m.me.userId)
      throw new HirzError('conflict', 'create the household key for yourself first');
    if (target.hrkWrapped && target.userId === m.me.userId)
      throw new HirzError('conflict', 'already holding the household key');
    await this.d.repo.updateMember(target.userId, { hrkWrapped: sealed });
  }

  /** New HRK: every wrap and household tag goes; the next unlocked admin creates a fresh key. */
  async rotateHrk(m: Membership): Promise<void> {
    const members = await this.d.repo.members(m.household.id);
    for (const x of members) await this.d.repo.updateMember(x.userId, { hrkWrapped: null });
    await this.d.vault.clearHouseholdTags(members.map((x) => x.userId));
    await this.d.repo.update(m.household.id, { hrkRotationRecommended: false });
  }

  /** household tag → number of *other* members whose current vault holds it (cross-member reuse). */
  async reuseCounts(userId: string): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const me = await this.d.repo.membership(userId);
    if (!me?.hrkWrapped) return out;
    for (const other of await this.d.repo.members(me.householdId)) {
      if (other.userId === userId || !other.hrkWrapped) continue;
      const tags = new Set(
        (await this.d.vault.mergedEntries(other.userId)).merged
          .map((e) => e.householdReuseTag)
          .filter((t): t is string => !!t),
      );
      for (const t of tags) out.set(t, (out.get(t) ?? 0) + 1);
    }
    return out;
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_HOUSEHOLD_SNAPSHOT]: async () => {
      const now = Date.now();
      for (const hh of await this.d.repo.all()) {
        const rows = await this.d.repo.members(hh.id);
        const scores: (number | null)[] = [];
        let tz = 'UTC';
        for (const r of rows) {
          const u = await this.d.users.byId(r.userId);
          if (!u) continue;
          if (r.role === 'admin') tz = u.timezone;
          scores.push(await this.scoreOf(u));
        }
        const agg = HouseholdService.aggregate(scores);
        await this.d.findingsRepo.upsertSnapshot({
          id: newId('scs'),
          ownerType: 'household',
          ownerId: hh.id,
          date: localDate(now, tz),
          total: agg.total === null ? null : Math.round(agg.total * 100),
          coverage: agg.coverage,
          pillarsJson: {},
          createdAt: now,
        });
      }
    },
  };

  /** Nightly, after the per-user snapshots (02:00 UTC). */
  readonly schedules: Schedule[] = [
    async (now) => [
      {
        kind: JOB_HOUSEHOLD_SNAPSHOT,
        payload: {},
        dedupeKey: `${JOB_HOUSEHOLD_SNAPSHOT}:${new Date(now).toISOString().slice(0, 10)}`,
        runAt: Math.floor(now / DAY) * DAY + 2 * HOUR + 30 * 60_000,
      },
    ],
  ];
}
