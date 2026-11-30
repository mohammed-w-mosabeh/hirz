import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { drillCompleteSchema, drillListSchema, drillSchema, drillSettingsSchema } from '@hirz/shared';
import type { AppContext } from '../context.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });

/** Recovery fire drills (PLAN §2.3, §10, ADR 0022). Scoped to the signed-in user. */
export function drillRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/v1/drills',
    { config: { policy: 'user' }, schema: { tags: ['accounts'], response: { 200: drillListSchema } } },
    async (req) => ctx.drillService.list(req.auth!.user),
  );

  r.post(
    '/api/v1/drills/:id/complete',
    {
      config: { policy: 'user', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['accounts'],
        params: idParams,
        body: drillCompleteSchema,
        response: { 200: drillSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const drill = await ctx.drillService.complete(auth.user, req.params.id, req.body.items);
      await ctx.audit.append({
        action: 'drill.complete',
        actor: auth.user.id,
        target: drill.accountId,
        meta: { status: drill.status },
      });
      return drill;
    },
  );

  r.put(
    '/api/v1/drills/settings',
    {
      config: { policy: 'user' },
      schema: { tags: ['accounts'], body: drillSettingsSchema, response: { 200: drillListSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const list = await ctx.drillService.setMonths(auth.user, req.body.months);
      await ctx.audit.append({
        action: 'drill.settings',
        actor: auth.user.id,
        meta: { months: req.body.months },
      });
      return list;
    },
  );
}
