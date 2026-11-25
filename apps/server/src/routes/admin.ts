import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { auditListSchema } from '@hirz/shared';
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
}
