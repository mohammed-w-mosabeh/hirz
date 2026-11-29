import type { FastifyInstance } from 'fastify';
import { HirzError } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { DEMO_HANDLE } from '../demo/seed.ts';
import { startSession } from '../plugins/auth.ts';

/** Writes allowed in demo mode: entering the demo and leaving it. */
const DEMO_WRITE_ALLOW = new Set(['/api/v1/demo/login', '/api/v1/auth/logout']);

/** Demo mode (ADR 0018): read-only API and a credential-less way in. */
export function demoRoutes(app: FastifyInstance, ctx: AppContext): void {
  if (ctx.config.demoMode) {
    app.addHook('onRequest', async (req) => {
      if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
      if (!DEMO_WRITE_ALLOW.has(req.url.split('?')[0]!)) throw new HirzError('demo_read_only');
    });
  }

  app.post(
    '/api/v1/demo/login',
    {
      config: { policy: 'public', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: { tags: ['demo'] },
    },
    async (req, reply) => {
      if (!ctx.config.demoMode) throw new HirzError('not_found');
      const user = await ctx.users.byHandle(DEMO_HANDLE);
      if (!user) throw new HirzError('not_found');
      const session = await startSession(ctx, req, reply, user.id, { reauth: false });
      return { csrfToken: session.csrfToken };
    },
  );
}
