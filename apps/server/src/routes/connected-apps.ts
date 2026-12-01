import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  appReviewBodySchema,
  connectedAppsSchema,
  githubCheckBodySchema,
  githubCheckSchema,
  PLATFORMS,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';

const platformParams = z.object({ platform: z.enum(PLATFORMS) });

/** Connected-apps reviews (PLAN §2.9, ADR 0032). */
export function connectedAppRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const S = ctx.connectedApps;

  r.get(
    '/api/v1/connected-apps',
    {
      config: { policy: 'user' },
      schema: { tags: ['connected-apps'], response: { 200: connectedAppsSchema } },
    },
    async (req) => S.list(req.auth!.user.id),
  );

  r.put(
    '/api/v1/connected-apps/:platform/review',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['connected-apps'],
        params: platformParams,
        body: appReviewBodySchema,
        response: { 200: connectedAppsSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.review(u, req.params.platform, req.body);
      return S.list(u);
    },
  );

  r.delete(
    '/api/v1/connected-apps/:platform/review',
    {
      config: { policy: 'user' },
      schema: { tags: ['connected-apps'], params: platformParams, response: { 200: connectedAppsSchema } },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.remove(u, req.params.platform);
      return S.list(u);
    },
  );

  // The token is in the body only for this request; it's never stored or logged.
  r.post(
    '/api/v1/connected-apps/github/check',
    {
      config: { policy: 'user', rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: { tags: ['connected-apps'], body: githubCheckBodySchema, response: { 200: githubCheckSchema } },
    },
    async (req) => {
      const out = await S.githubCheck(req.body.token);
      await ctx.audit.append({ action: 'connected_apps.github_check', actor: req.auth!.user.id });
      return out;
    },
  );
}
