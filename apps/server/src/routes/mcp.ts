import type { FastifyInstance } from 'fastify';
import { HirzError, type Locale } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { handleMcp } from '../mcp/server.ts';

/** Read-only MCP endpoint (ADR 0042). A personal API token with the read scope, nothing else. */
export function mcpRoutes(app: FastifyInstance, ctx: AppContext): void {
  void ctx;
  app.post(
    '/api/v1/mcp',
    {
      config: { policy: 'user', rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: { tags: ['mcp'], hide: true },
    },
    async (req, reply) => {
      const auth = req.auth!;
      if (!auth.apiTokenId) throw new HirzError('forbidden', 'use a personal API token');
      const authorization = req.headers.authorization!;
      const get = async (path: string) => {
        const res = await app.inject({ method: 'GET', url: path, headers: { authorization } });
        if (res.statusCode !== 200) throw new Error(`upstream ${res.statusCode}`);
        return res.json() as unknown;
      };
      const out = await handleMcp(req.body, get, auth.user.locale as Locale);
      if (out === null) return reply.code(202).send();
      return reply.type('application/json').send(out);
    },
  );
  // No server-initiated stream and no sessions (stateless): GET and DELETE are 405 per the transport spec.
  for (const method of ['GET', 'DELETE'] as const)
    app.route({
      method,
      url: '/api/v1/mcp',
      config: { policy: 'public' },
      schema: { hide: true },
      handler: async (_req, reply) => reply.code(405).header('allow', 'POST').send(),
    });
}
