import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { deviceCreateSchema, deviceListSchema, deviceEditSchema } from '@hirz/shared';
import type { AppContext } from '../context.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });

/** The user's devices and their guided checks (PLAN §2.8, ADR 0030). */
export function deviceRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const S = ctx.devices;
  const audit = (actor: string, action: string, target: string) =>
    ctx.audit.append({ action, actor, target });

  r.get(
    '/api/v1/devices',
    { config: { policy: 'user' }, schema: { tags: ['devices'], response: { 200: deviceListSchema } } },
    async (req) => S.list(req.auth!.user.id),
  );

  r.post(
    '/api/v1/devices',
    {
      config: { policy: 'user', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags: ['devices'], body: deviceCreateSchema, response: { 200: deviceListSchema } },
    },
    async (req) => {
      const u = req.auth!.user.id;
      const row = await S.create(u, req.body);
      await audit(u, 'device.add', row.id);
      return S.list(u);
    },
  );

  r.patch(
    '/api/v1/devices/:id',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['devices'],
        params: idParams,
        body: deviceEditSchema,
        response: { 200: deviceListSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.update(await S.require(u, req.params.id), req.body);
      return S.list(u);
    },
  );

  r.delete(
    '/api/v1/devices/:id',
    { config: { policy: 'user' }, schema: { tags: ['devices'], params: idParams } },
    async (req, reply) => {
      const u = req.auth!.user.id;
      await S.remove(await S.require(u, req.params.id));
      await audit(u, 'device.remove', req.params.id);
      return reply.status(204).send();
    },
  );
}
