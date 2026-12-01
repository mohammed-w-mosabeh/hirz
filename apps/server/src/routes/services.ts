import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { HirzError, servicesStatusSchema } from '@hirz/shared';
import type { AppContext } from '../context.ts';

/** Self-hosted services check, instance admins only (PLAN §2.6, ADR 0031). */
export function serviceRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/v1/admin/services',
    { config: { policy: 'admin' }, schema: { tags: ['admin'], response: { 200: servicesStatusSchema } } },
    async () => ctx.services.status(),
  );

  r.post(
    '/api/v1/admin/services/scan',
    {
      config: { policy: 'admin', rateLimit: { max: 6, timeWindow: '1 minute' } },
      schema: { tags: ['admin'], response: { 200: servicesStatusSchema } },
    },
    async (req) => {
      if (!(await ctx.services.enabled())) throw new HirzError('provider_disabled');
      await ctx.audit.append({ action: 'services.scan', actor: req.auth!.user.id });
      return ctx.services.scan();
    },
  );
}
