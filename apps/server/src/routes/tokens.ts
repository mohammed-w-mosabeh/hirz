import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { apiTokenCreatedSchema, apiTokenCreateSchema, apiTokenListSchema } from '@hirz/shared';
import type { AppContext } from '../context.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });

/** Personal API tokens (ADR 0040). Browser sessions only: `/me/…` never accepts a token. */
export function tokenRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['me'];

  r.get(
    '/api/v1/me/tokens',
    { config: { policy: 'user' }, schema: { tags, response: { 200: apiTokenListSchema } } },
    async (req) => ({ tokens: await ctx.apiTokens.list(req.auth!.user.id) }),
  );

  r.post(
    '/api/v1/me/tokens',
    {
      config: { policy: 'user', reauth: true, rateLimit: { max: 20, timeWindow: '1 hour' } },
      schema: { tags, body: apiTokenCreateSchema, response: { 200: apiTokenCreatedSchema } },
    },
    async (req) => ctx.apiTokens.create(req.auth!.user.id, req.body),
  );

  r.delete(
    '/api/v1/me/tokens/:id',
    { config: { policy: 'user' }, schema: { tags, params: idParams, response: { 200: apiTokenListSchema } } },
    async (req) => {
      await ctx.apiTokens.revoke(req.auth!.user.id, req.params.id);
      return { tokens: await ctx.apiTokens.list(req.auth!.user.id) };
    },
  );
}
