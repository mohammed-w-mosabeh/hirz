import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { programListSchema, programStepUpdateSchema } from '@hirz/shared';
import type { AppContext } from '../context.ts';

const keyParams = z.object({ key: z.string().regex(/^[a-z0-9_]{2,40}$/) });
const stepParams = keyParams.extend({ step: z.string().regex(/^manual:[a-z0-9_]{2,60}$/) });

/** Guided programs (PLAN §2.5, §10, ADR 0035). */
export function programRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const S = ctx.programs;
  const list = async (userId: string) => ({ programs: await S.list(userId) });

  r.get(
    '/api/v1/programs',
    { config: { policy: 'user' }, schema: { tags: ['programs'], response: { 200: programListSchema } } },
    async (req) => list(req.auth!.user.id),
  );

  r.post(
    '/api/v1/programs/:key/enroll',
    {
      config: { policy: 'user' },
      schema: { tags: ['programs'], params: keyParams, response: { 200: programListSchema } },
    },
    async (req) => {
      await S.enroll(req.auth!.user.id, req.params.key);
      return list(req.auth!.user.id);
    },
  );

  r.delete(
    '/api/v1/programs/:key',
    {
      config: { policy: 'user' },
      schema: { tags: ['programs'], params: keyParams, response: { 200: programListSchema } },
    },
    async (req) => {
      await S.leave(req.auth!.user.id, req.params.key);
      return list(req.auth!.user.id);
    },
  );

  r.put(
    '/api/v1/programs/:key/steps/:step',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['programs'],
        params: stepParams,
        body: programStepUpdateSchema,
        response: { 200: programListSchema },
      },
    },
    async (req) => {
      await S.setManual(req.auth!.user.id, req.params.key, req.params.step, req.body.done);
      return list(req.auth!.user.id);
    },
  );
}
