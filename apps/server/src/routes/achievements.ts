import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { achievementListSchema, achievementSettingsSchema } from '@hirz/shared';
import type { AppContext } from '../context.ts';

/** Achievements / badges, opt-out (PLAN §2.4, ADR 0036). */
export function achievementRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/v1/achievements',
    {
      config: { policy: 'user' },
      schema: { tags: ['achievements'], response: { 200: achievementListSchema } },
    },
    async (req) => ctx.achievements.list(req.auth!.user.id),
  );

  r.put(
    '/api/v1/achievements/settings',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['achievements'],
        body: achievementSettingsSchema,
        response: { 200: achievementListSchema },
      },
    },
    async (req) => {
      await ctx.achievements.setEnabled(req.auth!.user.id, req.body.enabled);
      return ctx.achievements.list(req.auth!.user.id);
    },
  );
}
