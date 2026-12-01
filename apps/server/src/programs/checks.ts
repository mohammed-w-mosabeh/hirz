import { and, eq, isNotNull, or } from 'drizzle-orm';
import type { ProgramCheck } from '@hirz/shared';
import type { AppContext } from '../context.ts';

/** The conditions `check` steps use (ADR 0035), from the user's own data only. */
export async function programChecks(ctx: AppContext, userId: string): Promise<Record<ProgramCheck, boolean>> {
  const { db, t } = ctx.h;
  const user = await ctx.users.byId(userId);
  const accounts = user ? (await ctx.accountService.list(user, { withPrivate: false })).accounts : [];
  const membership = await ctx.householdService.membershipOf(userId);
  const members = membership ? await ctx.households.members(membership.household.id) : [];
  const identities = await ctx.identities.forUser(userId);
  const reviews = await db
    .select({ u: t.appReviews.userId })
    .from(t.appReviews)
    .where(eq(t.appReviews.userId, userId))
    .limit(1);
  const drills = await db
    .select({ id: t.recoveryDrills.id })
    .from(t.recoveryDrills)
    .where(and(eq(t.recoveryDrills.userId, userId), isNotNull(t.recoveryDrills.completedAt)))
    .limit(1);
  const devices = await db
    .select({ id: t.endpoints.id })
    .from(t.endpoints)
    .where(
      and(
        eq(t.endpoints.userId, userId),
        or(isNotNull(t.endpoints.reviewedAt), eq(t.endpoints.source, 'agent')),
      ),
    )
    .limit(1);
  const brokers = await db
    .select({ id: t.brokerRequests.id })
    .from(t.brokerRequests)
    .where(eq(t.brokerRequests.userId, userId))
    .limit(1);
  return {
    email_account_critical: accounts.some(
      (a) => a.status === 'active' && a.tier === 'critical' && a.category === 'email',
    ),
    connected_apps_reviewed: reviews.length > 0,
    drill_done: drills.length > 0,
    household_created: !!membership,
    household_members: members.length >= 2,
    device_added: devices.length > 0,
    broker_request: brokers.length > 0,
    username_added: identities.some((i) => i.type === 'username'),
    domain_added: (await ctx.domains.list(userId)).domains.length > 0,
  };
}
