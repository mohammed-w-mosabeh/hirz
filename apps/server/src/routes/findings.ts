import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  activitySchema,
  FINDING_STATUSES,
  findingActionSchema,
  findingListSchema,
  findingSchema,
  HirzError,
  scoreExplainSchema,
  scoreHistorySchema,
  scoreSchema,
  taskSchema,
  taskUpdateSchema,
  weekSchema,
} from '@hirz/shared';
import { explain } from '@hirz/scoring';
import type { AppContext } from '../context.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });
const daysQuery = z.object({ days: z.coerce.number().int().min(1).max(730).default(365) });

/** Findings, score and weekly plan (PLAN §10, ADR 0014). Every query is scoped to the signed-in user. */
export function findingRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const F = ctx.findingsService;

  r.get(
    '/api/v1/findings',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['findings'],
        querystring: z.object({ status: z.enum(FINDING_STATUSES).optional() }),
        response: { 200: findingListSchema },
      },
    },
    async (req) => {
      const ev = await F.evaluate(req.auth!.user);
      const rows = ev.rows.filter((x) => !req.query.status || x.status === req.query.status);
      const list = F.present(ev, rows);
      // Biggest impact first, then newest.
      list.sort((a, b) => b.pointsLost - a.pointsLost || b.firstSeen - a.firstSeen);
      return { findings: list };
    },
  );

  r.patch(
    '/api/v1/findings/:id',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['findings'],
        params: idParams,
        body: findingActionSchema,
        response: { 200: findingSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const row = await ctx.findings.ownedBy(auth.user.id, req.params.id);
      if (!row) throw new HirzError('not_found');
      const b = req.body;
      const status =
        b.action === 'resolve'
          ? 'resolved'
          : b.action === 'ignore'
            ? 'ignored'
            : b.action === 'snooze'
              ? 'snoozed'
              : 'open';
      await F.setStatus(auth.user, row, status, Date.now(), b.action === 'snooze' ? b.days : 0);
      await ctx.audit.append({ action: `finding.${b.action}`, actor: auth.user.id, target: row.id });
      const ev = await F.evaluate(auth.user);
      const now = ev.rows.find((x) => x.id === row.id);
      if (!now) throw new HirzError('not_found');
      return F.present(ev, [now])[0]!;
    },
  );

  r.get(
    '/api/v1/score',
    { config: { policy: 'user', cli: true }, schema: { tags: ['score'], response: { 200: scoreSchema } } },
    async (req) => F.score(await F.evaluate(req.auth!.user)),
  );

  r.get(
    '/api/v1/score/explain',
    { config: { policy: 'user' }, schema: { tags: ['score'], response: { 200: scoreExplainSchema } } },
    async (req) => {
      const ev = await F.evaluate(req.auth!.user);
      const lost = explain(ev.input);
      const byId = new Map(ev.rows.map((x) => [x.id, x]));
      return {
        ...F.score(ev),
        contributions: [...lost]
          .filter(([, p]) => p > 0)
          .map(([findingId, pointsLost]) => {
            const row = byId.get(findingId)!;
            return {
              findingId,
              pillar: row.pillar as never,
              kind: row.kind as never,
              pointsLost,
            };
          })
          .sort((a, b) => b.pointsLost - a.pointsLost),
      };
    },
  );

  r.get(
    '/api/v1/score/history',
    {
      config: { policy: 'user' },
      schema: { tags: ['score'], querystring: daysQuery, response: { 200: scoreHistorySchema } },
    },
    async (req) => ctx.weekService.history(req.auth!.user, req.query.days),
  );

  r.get(
    '/api/v1/activity',
    {
      config: { policy: 'user' },
      schema: { tags: ['score'], querystring: daysQuery, response: { 200: activitySchema } },
    },
    async (req) => ctx.weekService.activity(req.auth!.user, req.query.days),
  );

  r.get(
    '/api/v1/tasks/week',
    { config: { policy: 'user' }, schema: { tags: ['tasks'], response: { 200: weekSchema } } },
    async (req) => ctx.weekService.week(req.auth!.user),
  );

  r.patch(
    '/api/v1/tasks/:id',
    {
      config: { policy: 'user' },
      schema: { tags: ['tasks'], params: idParams, body: taskUpdateSchema, response: { 200: taskSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const task = await ctx.findings.taskOwnedBy(auth.user.id, req.params.id);
      if (!task) throw new HirzError('not_found');
      await ctx.weekService.updateTask(auth.user, task, req.body.status);
      await ctx.audit.append({
        action: 'task.update',
        actor: auth.user.id,
        target: task.id,
        meta: { status: req.body.status },
      });
      const week = await ctx.weekService.week(auth.user);
      const t = week.tasks.find((x) => x.id === task.id);
      if (!t) throw new HirzError('not_found');
      return t;
    },
  );
}
