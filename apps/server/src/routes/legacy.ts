import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  legacyContactCreateSchema,
  legacyStateSchema,
  legacyUpdateSchema,
  legacyVerifySchema,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });

/** Digital legacy / emergency access (PLAN §2.12, ADR 0039). Every change needs a re-auth. */
export function legacyRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['legacy'];
  const state = (req: { auth: { user: Parameters<AppContext['legacy']['state']>[0] } | null }) =>
    ctx.legacy.state(req.auth!.user);

  r.get(
    '/api/v1/legacy',
    { config: { policy: 'user' }, schema: { tags, response: { 200: legacyStateSchema } } },
    async (req) => state(req),
  );

  r.put(
    '/api/v1/legacy',
    {
      config: { policy: 'user', reauth: true },
      schema: { tags, body: legacyUpdateSchema, response: { 200: legacyStateSchema } },
    },
    async (req) => {
      await ctx.legacy.update(req.auth!.user, req.body);
      return state(req);
    },
  );

  r.post(
    '/api/v1/legacy/contacts',
    {
      config: { policy: 'user', reauth: true },
      schema: {
        tags,
        body: legacyContactCreateSchema,
        response: { 200: legacyStateSchema.extend({ emailed: z.boolean() }) },
      },
    },
    async (req) => {
      const { emailed } = await ctx.legacy.addContact(req.auth!.user, req.body);
      return { ...(await state(req)), emailed };
    },
  );

  r.post(
    '/api/v1/legacy/contacts/:id/code',
    {
      config: { policy: 'user', reauth: true },
      schema: { tags, params: idParams, response: { 200: legacyStateSchema } },
    },
    async (req) => {
      await ctx.legacy.sendCode(req.auth!.user, req.params.id);
      return state(req);
    },
  );

  r.post(
    '/api/v1/legacy/contacts/:id/verify',
    {
      config: { policy: 'user', reauth: true },
      schema: {
        tags,
        params: idParams,
        body: legacyVerifySchema,
        response: { 200: legacyStateSchema.extend({ verified: z.boolean() }) },
      },
    },
    async (req) => {
      const verified = await ctx.legacy.verify(req.auth!.user, req.params.id, req.body.code);
      return { ...(await state(req)), verified };
    },
  );

  r.delete(
    '/api/v1/legacy/contacts/:id',
    {
      config: { policy: 'user', reauth: true },
      schema: { tags, params: idParams, response: { 200: legacyStateSchema } },
    },
    async (req) => {
      await ctx.legacy.removeContact(req.auth!.user, req.params.id);
      return state(req);
    },
  );
}
