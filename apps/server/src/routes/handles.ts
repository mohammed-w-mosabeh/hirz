import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { handleHitUpdateSchema, handleReportSchema, USERNAME_SITES } from '@hirz/shared';
import type { AppContext } from '../context.ts';

const params = z.object({ id: z.string().min(1).max(64) });
const siteParams = params.extend({ site: z.enum(USERNAME_SITES.map((s) => s.key) as [string, ...string[]]) });

/** Username exposure for the user's own handles (PLAN §2.3, ADR 0034). */
export function handleRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const S = ctx.handles;

  r.get(
    '/api/v1/identities/:id/handles',
    {
      config: { policy: 'user' },
      schema: { tags: ['identities'], params, response: { 200: handleReportSchema } },
    },
    async (req) => S.report(req.auth!.user.id, req.params.id),
  );

  r.post(
    '/api/v1/identities/:id/handles/check',
    {
      config: { policy: 'user', rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: { tags: ['identities'], params, response: { 202: handleReportSchema } },
    },
    async (req, reply) => {
      const u = req.auth!.user.id;
      await S.request(u, req.params.id);
      await ctx.audit.append({ action: 'identity.handle_check', actor: u, target: req.params.id });
      return reply.status(202).send(await S.report(u, req.params.id));
    },
  );

  r.patch(
    '/api/v1/identities/:id/handles/:site',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['identities'],
        params: siteParams,
        body: handleHitUpdateSchema,
        response: { 200: handleReportSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.setStatus(u, req.params.id, req.params.site, req.body.status);
      return S.report(u, req.params.id);
    },
  );
}
