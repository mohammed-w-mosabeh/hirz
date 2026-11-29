import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { checklistSchema, checklistUpdateSchema, HirzError } from '@hirz/shared';
import type { AppContext } from '../context.ts';

const keyParams = z.object({ itemKey: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/) });

/** Security checklist (PLAN §2.5, §10, ADR 0015). */
export function checklistRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/v1/checklist',
    { config: { policy: 'user' }, schema: { tags: ['checklist'], response: { 200: checklistSchema } } },
    async (req) => (await ctx.findingsService.evaluate(req.auth!.user)).checklist,
  );

  r.put(
    '/api/v1/checklist/:itemKey',
    {
      config: { policy: 'user', rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: {
        tags: ['checklist'],
        params: keyParams,
        body: checklistUpdateSchema,
        response: { 200: checklistSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const { itemKey } = req.params;
      if (!ctx.checklistCatalog.some((c) => c.key === itemKey)) throw new HirzError('not_found');
      const before = (await ctx.findingsService.evaluate(auth.user)).checklist;
      // An item Hirz detected from your data can't be un-ticked while the data says it's done.
      if (before.items.find((i) => i.key === itemKey)?.autoDone && req.body.state !== 'done')
        throw new HirzError('conflict');
      await ctx.checklist.set(auth.user.id, itemKey, req.body.state);
      return (await ctx.findingsService.evaluate(auth.user)).checklist;
    },
  );
}
