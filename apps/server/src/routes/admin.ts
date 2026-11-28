import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { auditListSchema, HirzError, jobListSchema } from '@hirz/shared';
import type { AppContext } from '../context.ts';

export function adminRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/api/v1/admin/audit',
    {
      config: { policy: 'admin' },
      schema: {
        tags: ['admin'],
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(500).default(100),
          beforeId: z.coerce.number().int().positive().optional(),
        }),
        response: { 200: auditListSchema },
      },
    },
    async (req) => {
      const rows = await ctx.audit.list({ limit: req.query.limit, beforeId: req.query.beforeId });
      return {
        // ip_hash stays server-side: admins see who/what/when, not network identifiers.
        entries: rows.map(({ ipHash: _ip, prevHash: _p, ...e }) => e),
        chain: await ctx.audit.verifyChain(),
      };
    },
  );

  app.withTypeProvider<ZodTypeProvider>().get(
    '/api/v1/admin/jobs',
    {
      config: { policy: 'admin' },
      schema: {
        tags: ['admin'],
        querystring: z.object({
          status: z.enum(['queued', 'running', 'done', 'dead']).optional(),
          limit: z.coerce.number().int().min(1).max(500).default(100),
        }),
        response: { 200: jobListSchema },
      },
    },
    async (req) => ({
      // Payloads stay server-side (ids only, but admins don't need them).
      jobs: (await ctx.jobs.list(req.query)).map(
        ({ payload: _p, dedupeKey: _k, lockedBy: _l, lockedAt: _a, ...j }) => j,
      ),
    }),
  );

  app.withTypeProvider<ZodTypeProvider>().post(
    '/api/v1/admin/jobs/:id/retry',
    {
      config: { policy: 'admin' },
      schema: { tags: ['admin'], params: z.object({ id: z.string().min(1).max(64) }) },
    },
    async (req, reply) => {
      if (!(await ctx.jobs.retry(req.params.id))) throw new HirzError('not_found');
      await ctx.audit.append({ action: 'job.retry', actor: req.auth!.user.id, target: req.params.id });
      void ctx.worker.drain();
      return reply.status(204).send();
    },
  );

  app.withTypeProvider<ZodTypeProvider>().post(
    '/api/v1/admin/breach-catalog/sync',
    {
      config: { policy: 'admin', rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: { tags: ['admin'] },
    },
    async (req, reply) => {
      if (!(await ctx.breachService.catalogEnabled())) throw new HirzError('provider_disabled');
      await ctx.breachService.requestCatalogSync();
      await ctx.audit.append({ action: 'breach_catalog.sync_requested', actor: req.auth!.user.id });
      void ctx.worker.drain();
      return reply.status(202).send({ queued: true });
    },
  );
}
