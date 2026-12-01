import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  brokerListSchema,
  brokerQuerySchema,
  brokerRequestCreateSchema,
  brokerRequestListSchema,
  brokerRequestUpdateSchema,
  HirzError,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });

/** Data brokers and deletion requests (PLAN §2.9, ADR 0033). */
export function brokerRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const S = ctx.brokers;
  const list = async (userId: string) => ({ requests: await S.requests(userId) });

  r.get(
    '/api/v1/brokers',
    {
      config: { policy: 'user' },
      schema: { tags: ['brokers'], querystring: brokerQuerySchema, response: { 200: brokerListSchema } },
    },
    async (req) => S.search(req.query.region, req.query.q, req.query.limit),
  );

  r.get(
    '/api/v1/broker-requests',
    { config: { policy: 'user' }, schema: { tags: ['brokers'], response: { 200: brokerRequestListSchema } } },
    async (req) => list(req.auth!.user.id),
  );

  r.post(
    '/api/v1/broker-requests',
    {
      config: { policy: 'user', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['brokers'],
        body: brokerRequestCreateSchema,
        response: { 200: brokerRequestListSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.create(u, req.body);
      return list(u);
    },
  );

  r.patch(
    '/api/v1/broker-requests/:id',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['brokers'],
        params: idParams,
        body: brokerRequestUpdateSchema,
        response: { 200: brokerRequestListSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.update(u, req.params.id, req.body);
      return list(u);
    },
  );

  r.delete(
    '/api/v1/broker-requests/:id',
    { config: { policy: 'user' }, schema: { tags: ['brokers'], params: idParams } },
    async (req, reply) => {
      await S.remove(req.auth!.user.id, req.params.id);
      return reply.status(204).send();
    },
  );

  r.post(
    '/api/v1/admin/brokers/sync',
    {
      config: { policy: 'admin', rateLimit: { max: 3, timeWindow: '1 minute' } },
      schema: { tags: ['admin'], response: { 200: z.object({ count: z.number() }) } },
    },
    async (req) => {
      if (!(await S.registryEnabled())) throw new HirzError('provider_disabled');
      const count = await S.sync();
      await ctx.audit.append({ action: 'brokers.sync', actor: req.auth!.user.id, meta: { count } });
      return { count };
    },
  );
}
