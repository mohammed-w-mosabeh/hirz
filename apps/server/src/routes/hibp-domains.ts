import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { HirzError, hibpDomainListSchema, type HibpDomainList } from '@hirz/shared';
import type { AppContext } from '../context.ts';

/**
 * Admin → Domain breaches (ADR 0023). Results cover every address on the operator's verified domains,
 * including people outside Hirz, so only admins see them and every view is audited.
 */
export function hibpDomainRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  const list = async (): Promise<HibpDomainList> => {
    const verified = await ctx.infostealer.subscribedDomains();
    const rows = new Map((await ctx.hibpDomains.all()).map((x) => [x.domain, x]));
    return {
      enabled: await ctx.domainSearch.enabled(),
      stealerEnabled: !!(await ctx.providers.get('hibp_stealer'))?.enabled,
      domains: await Promise.all(
        verified.map(async (domain) => {
          const row = rows.get(domain);
          const data = row ? await ctx.hibpDomains.read(row) : null;
          return {
            domain,
            checkedAt: row?.checkedAt ?? null,
            error: row?.error ?? null,
            breaches: Object.entries(data?.breaches ?? {})
              .map(([alias, names]) => ({ alias, names }))
              .sort((a, b) => a.alias.localeCompare(b.alias)),
            stealer: data?.stealer
              ? Object.entries(data.stealer)
                  .map(([alias, sites]) => ({ alias, sites }))
                  .sort((a, b) => a.alias.localeCompare(b.alias))
              : null,
          };
        }),
      ),
    };
  };

  r.get(
    '/api/v1/admin/hibp-domains',
    { config: { policy: 'admin' }, schema: { tags: ['admin'], response: { 200: hibpDomainListSchema } } },
    async (req) => {
      await ctx.audit.append({ action: 'hibp_domains.view', actor: req.auth!.user.id });
      return list();
    },
  );

  r.post(
    '/api/v1/admin/hibp-domains/check',
    {
      config: { policy: 'admin', rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: { tags: ['admin'] },
    },
    async (req, reply) => {
      if (!(await ctx.domainSearch.enabled())) throw new HirzError('provider_disabled');
      let domains: string[];
      try {
        domains = await ctx.domainSearch.syncAndQueue();
      } catch {
        throw new HirzError('upstream_failed');
      }
      await ctx.audit.append({
        action: 'hibp_domains.check_requested',
        actor: req.auth!.user.id,
        meta: { domains: domains.length },
      });
      void ctx.worker.drain();
      return reply.status(202).send({ queued: domains.length });
    },
  );
}
