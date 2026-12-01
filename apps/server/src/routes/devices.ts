import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  checkinCodeSchema,
  deviceCreateSchema,
  deviceEditSchema,
  deviceListSchema,
  postureEnrolledSchema,
  postureEnrollSchema,
  postureReportSchema,
} from '@hirz/shared';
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

  // ---- Agent check-in (ADR 0030 amendment 30b) ----

  r.post(
    '/api/v1/devices/:id/checkin-code',
    {
      config: { policy: 'user', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['devices'], params: idParams, response: { 200: checkinCodeSchema } },
    },
    async (req) => {
      const u = req.auth!.user.id;
      const out = await S.checkinCode(await S.require(u, req.params.id));
      await audit(u, 'device.checkin_code', req.params.id);
      return out;
    },
  );

  r.delete(
    '/api/v1/devices/:id/checkin',
    { config: { policy: 'user' }, schema: { tags: ['devices'], params: idParams } },
    async (req, reply) => {
      const u = req.auth!.user.id;
      await S.revokeCheckin(await S.require(u, req.params.id));
      await audit(u, 'device.checkin_revoked', req.params.id);
      return reply.status(204).send();
    },
  );

  // The agent authenticates with its one-time code in the body.
  r.post(
    '/api/agent/v1/posture/enroll',
    {
      config: { policy: 'public', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['agent'], body: postureEnrollSchema, response: { 200: postureEnrolledSchema } },
    },
    async (req) => {
      const out = await S.enroll(req.body.code, req.body.version);
      await ctx.audit.append({ action: 'device.checkin_enrolled', actor: null, target: out.deviceId });
      return out;
    },
  );

  r.post(
    '/api/agent/v1/posture',
    {
      config: { policy: 'posture', rateLimit: { max: 10, timeWindow: '1 minute' } },
      bodyLimit: 16 * 1024,
      schema: { tags: ['agent'], body: postureReportSchema },
    },
    async (req, reply) => {
      await S.report(req.postureDevice!, req.body);
      return reply.status(204).send();
    },
  );
}
