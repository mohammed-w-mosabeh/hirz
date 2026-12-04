import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  domainCreateSchema,
  domainListSchema,
  domainUpdateSchema,
  lookalikeListSchema,
  providerWatchSchema,
  providerWatchUpdateSchema,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });

/** Owned domains (PLAN §2.7, ADR 0025). */
export function domainRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const S = ctx.domains;
  const audit = (actor: string, action: string, target: string) =>
    ctx.audit.append({ action, actor, target });

  r.get(
    '/api/v1/domains',
    {
      config: { policy: 'user', cli: true },
      schema: { tags: ['domains'], response: { 200: domainListSchema } },
    },
    async (req) => S.list(req.auth!.user.id),
  );

  r.post(
    '/api/v1/domains',
    {
      // `hirz scan domain` (ADR 0020 amendment).
      config: { policy: 'user', cli: true, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags: ['domains'], body: domainCreateSchema, response: { 200: domainListSchema } },
    },
    async (req) => {
      const u = req.auth!.user.id;
      const row = await S.create(u, req.body.name);
      await audit(u, 'domain.add', row.id);
      return S.list(u);
    },
  );

  r.patch(
    '/api/v1/domains/:id',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['domains'],
        params: idParams,
        body: domainUpdateSchema,
        response: { 200: domainListSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.update(await S.require(u, req.params.id, true), req.body);
      await audit(u, 'domain.update', req.params.id);
      return S.list(u);
    },
  );

  r.delete(
    '/api/v1/domains/:id',
    { config: { policy: 'user' }, schema: { tags: ['domains'], params: idParams } },
    async (req, reply) => {
      const u = req.auth!.user.id;
      await S.remove(await S.require(u, req.params.id, true));
      await audit(u, 'domain.remove', req.params.id);
      return reply.status(204).send();
    },
  );

  r.post(
    '/api/v1/domains/:id/check',
    {
      config: { policy: 'user', cli: true, rateLimit: { max: 6, timeWindow: '1 minute' } },
      schema: { tags: ['domains'], params: idParams, response: { 200: domainListSchema } },
    },
    async (req) => {
      const u = req.auth!.user.id;
      const row = await S.require(u, req.params.id);
      await S.check(row.id);
      return S.list(u);
    },
  );

  // ---- Lookalikes (amendment 2.7c) ----

  r.get(
    '/api/v1/domains/:id/lookalikes',
    {
      config: { policy: 'user' },
      schema: { tags: ['domains'], params: idParams, response: { 200: lookalikeListSchema } },
    },
    async (req) => {
      const row = await S.require(req.auth!.user.id, req.params.id);
      return { hits: await ctx.lookalikes.hits('domain', row.id), enabled: await ctx.lookalikes.enabled() };
    },
  );

  const watch = async (userId: string) => {
    const u = await ctx.users.byId(userId);
    return {
      enabled: u?.settingsJson.lookalikeProviders === true,
      targets: await ctx.lookalikes.providerTargets(userId),
      hits: await ctx.lookalikes.hits('user', userId),
      providerOn: await ctx.lookalikes.enabled(),
    };
  };

  r.get(
    '/api/v1/lookalikes/providers',
    { config: { policy: 'user' }, schema: { tags: ['domains'], response: { 200: providerWatchSchema } } },
    async (req) => watch(req.auth!.user.id),
  );

  r.put(
    '/api/v1/lookalikes/providers',
    {
      config: { policy: 'user' },
      schema: { tags: ['domains'], body: providerWatchUpdateSchema, response: { 200: providerWatchSchema } },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await ctx.lookalikes.setProviderWatch(u, req.body.enabled);
      await audit(u, 'lookalike.providers', u);
      return watch(u);
    },
  );
}
