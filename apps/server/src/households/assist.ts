import { eq, or } from 'drizzle-orm';
import { newId } from '@hirz/db';
import {
  ASSIST_REQUEST_TTL_MS,
  ASSIST_SESSION_MS,
  HirzError,
  type AssistSession,
  type AssistView,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import type { UserRow } from '../repos/users.ts';

/** Household assist sessions (ADR 0041). Every call re-checks the session and both memberships. */

type Row = AppContext['h']['t']['assistSessions']['$inferSelect'];

const t = (ctx: AppContext) => ctx.h.t.assistSessions;
const live = (r: Row, now: number) => r.status !== 'ended' && r.expiresAt > now;

async function audit(
  ctx: AppContext,
  action: string,
  actor: string,
  r: Row,
  meta: Record<string, unknown> = {},
) {
  await ctx.audit.append({ action, actor, target: r.memberId, meta: { session: r.id, ...meta } });
}

/** Both people still in the session's household, the admin still an admin. */
async function stillValid(ctx: AppContext, r: Row): Promise<boolean> {
  const [a, m] = await Promise.all([
    ctx.households.membership(r.adminId),
    ctx.households.membership(r.memberId),
  ]);
  return a?.householdId === r.householdId && a.role === 'admin' && m?.householdId === r.householdId;
}

async function toApi(ctx: AppContext, r: Row, me: string): Promise<AssistSession> {
  const [a, m] = await Promise.all([ctx.users.byId(r.adminId), ctx.users.byId(r.memberId)]);
  return {
    id: r.id,
    adminId: r.adminId,
    adminName: a?.displayName ?? '',
    memberId: r.memberId,
    memberName: m?.displayName ?? '',
    status: r.status === 'active' ? 'active' : 'requested',
    as: r.adminId === me ? 'admin' : 'member',
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
  };
}

async function byId(ctx: AppContext, id: string): Promise<Row | undefined> {
  const [r] = await ctx.h.db
    .select()
    .from(t(ctx))
    .where(eq(t(ctx).id, id));
  return r;
}

/** The caller's open requests and active sessions, on either side. */
export async function listAssist(
  ctx: AppContext,
  userId: string,
  now = Date.now(),
): Promise<AssistSession[]> {
  const rows = await ctx.h.db
    .select()
    .from(t(ctx))
    .where(or(eq(t(ctx).adminId, userId), eq(t(ctx).memberId, userId)))
    .orderBy(t(ctx).createdAt);
  const out: AssistSession[] = [];
  for (const r of rows) if (live(r, now) && (await stillValid(ctx, r))) out.push(await toApi(ctx, r, userId));
  return out;
}

export async function requestAssist(ctx: AppContext, admin: UserRow, memberId: string, now = Date.now()) {
  const m = await ctx.householdService.require(admin.id, { admin: true });
  if (memberId === admin.id) throw new HirzError('conflict', 'cannot assist yourself');
  await ctx.householdService.memberOf(m, memberId);
  const open = (await listAssist(ctx, admin.id, now)).some(
    (s) => s.as === 'admin' && s.memberId === memberId,
  );
  if (open) throw new HirzError('conflict', 'already requested');
  const row: Row = {
    id: newId('ast'),
    householdId: m.household.id,
    adminId: admin.id,
    memberId,
    status: 'requested',
    createdAt: now,
    acceptedAt: null,
    expiresAt: now + ASSIST_REQUEST_TTL_MS,
    endedAt: null,
  };
  await ctx.h.db.insert(t(ctx)).values(row);
  await audit(ctx, 'assist.requested', admin.id, row);
}

export async function acceptAssist(ctx: AppContext, member: UserRow, id: string, now = Date.now()) {
  const r = await byId(ctx, id);
  if (
    !r ||
    r.memberId !== member.id ||
    r.status !== 'requested' ||
    !live(r, now) ||
    !(await stillValid(ctx, r))
  )
    throw new HirzError('not_found');
  await ctx.h.db
    .update(t(ctx))
    .set({ status: 'active', acceptedAt: now, expiresAt: now + ASSIST_SESSION_MS })
    .where(eq(t(ctx).id, r.id));
  await audit(ctx, 'assist.accepted', member.id, r);
}

/** Either side ends it (a request can be declined the same way). */
export async function endAssist(ctx: AppContext, user: UserRow, id: string, now = Date.now()) {
  const r = await byId(ctx, id);
  if (!r || (r.adminId !== user.id && r.memberId !== user.id) || !live(r, now))
    throw new HirzError('not_found');
  await ctx.h.db
    .update(t(ctx))
    .set({ status: 'ended', endedAt: now })
    .where(eq(t(ctx).id, r.id));
  await audit(ctx, 'assist.ended', user.id, r);
}

/** The active session the admin is working in, and the member's user row. */
async function active(ctx: AppContext, admin: UserRow, id: string, now: number) {
  const r = await byId(ctx, id);
  if (!r || r.adminId !== admin.id || r.status !== 'active' || !live(r, now) || !(await stillValid(ctx, r)))
    throw new HirzError('not_found');
  const member = await ctx.users.byId(r.memberId);
  if (!member) throw new HirzError('not_found');
  return { r, member };
}

export async function assistView(
  ctx: AppContext,
  admin: UserRow,
  id: string,
  now = Date.now(),
): Promise<AssistView> {
  const { r, member } = await active(ctx, admin, id, now);
  const week = await ctx.weekService.week(member, now);
  const checklist = (await ctx.findingsService.evaluate(member)).checklist;
  // Never pass reuse tags along (ADR 0019).
  const scrub = <F extends { details: Record<string, unknown> }>(f: F): F => {
    const { group: _g, ...details } = f.details;
    return { ...f, details: details as F['details'] };
  };
  return {
    session: await toApi(ctx, r, admin.id),
    tasks: week.tasks.map((x) => ({ ...x, finding: scrub(x.finding) })),
    checklist: checklist.items.filter((i) => i.applicable && i.state === 'todo'),
  };
}

export async function assistChecklist(
  ctx: AppContext,
  admin: UserRow,
  id: string,
  itemKey: string,
  state: 'todo' | 'done' | 'na',
  now = Date.now(),
) {
  const { r, member } = await active(ctx, admin, id, now);
  if (!ctx.checklistCatalog.some((c) => c.key === itemKey)) throw new HirzError('not_found');
  const before = (await ctx.findingsService.evaluate(member)).checklist;
  if (before.items.find((i) => i.key === itemKey)?.autoDone && state !== 'done')
    throw new HirzError('conflict');
  await ctx.checklist.set(member.id, itemKey, state);
  await audit(ctx, 'assist.checklist', admin.id, r, { itemKey, state });
}

export async function assistTask(
  ctx: AppContext,
  admin: UserRow,
  id: string,
  taskId: string,
  status: 'open' | 'done' | 'skipped',
  now = Date.now(),
) {
  const { r, member } = await active(ctx, admin, id, now);
  const task = await ctx.findings.taskOwnedBy(member.id, taskId);
  if (!task) throw new HirzError('not_found');
  await ctx.weekService.updateTask(member, task, status, now);
  await audit(ctx, 'assist.task', admin.id, r, { taskId, status });
}

/** For the data export: who, when, on both sides. */
export async function exportAssist(ctx: AppContext, userId: string) {
  const rows = await ctx.h.db
    .select()
    .from(t(ctx))
    .where(or(eq(t(ctx).adminId, userId), eq(t(ctx).memberId, userId)));
  return rows.map((r) => ({
    as: r.adminId === userId ? 'admin' : 'member',
    otherUserId: r.adminId === userId ? r.memberId : r.adminId,
    status: r.status,
    createdAt: r.createdAt,
    acceptedAt: r.acceptedAt,
    endedAt: r.endedAt,
  }));
}
