import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  HirzError,
  providerDef,
  PROVIDERS,
  providerListSchema,
  providerUpdateSchema,
  type ProviderStatus,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { assertRecentReauth } from '../plugins/auth.ts';
import { META } from '../repos/meta.ts';

async function list(ctx: AppContext, isAdmin: boolean) {
  const settings = await ctx.providers.all();
  const builtins: ProviderStatus[] = PROVIDERS.map((def) => {
    const s = settings.get(def.id);
    const keyFrom = 'keyFrom' in def ? def.keyFrom : null;
    return {
      ...def,
      hosts: [...def.hosts],
      keyFrom,
      enabled: s?.enabled ?? false,
      // A shared key counts as this provider's key (ADR 0023).
      hasKey: !!(keyFrom ? settings.get(keyFrom) : s)?.apiKeyEnc,
      lastUsedAt: s?.lastUsedAt ?? null,
      lastError: s?.lastError ?? null,
      plugin: null,
    };
  });
  // Plugins (ADR 0044) after the built-ins; their strings come from the manifest.
  const plugins: ProviderStatus[] = ctx.plugins.list().map(({ def, manifest: m }) => {
    const s = settings.get(def.id);
    return {
      ...def,
      hosts: [...def.hosts],
      keyFrom: null,
      enabled: s?.enabled ?? false,
      hasKey: !!s?.apiKeyEnc,
      lastUsedAt: s?.lastUsedAt ?? null,
      lastError: s?.lastError ?? null,
      plugin: { kind: m.kind, name: m.name, purpose: m.purpose, sends: m.sends },
    };
  });
  return {
    providers: [...builtins, ...plugins],
    egressEnabled: ctx.egress.enabled,
    reviewed: (await ctx.meta.get(META.providersReviewed)) !== undefined,
    ...(isAdmin && ctx.plugins.errors.length ? { pluginErrors: ctx.plugins.errors } : {}),
  };
}

/**
 * Privacy page API (PLAN §5.4, ADR 0009). Every signed-in user may see which providers are on and what
 * they receive; only admins change them. API keys are write-only.
 */
export function providerRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/v1/providers',
    { config: { policy: 'user' }, schema: { tags: ['privacy'], response: { 200: providerListSchema } } },
    async (req) => list(ctx, req.auth!.user.role === 'admin'),
  );

  r.put(
    '/api/v1/admin/providers/:id',
    {
      config: { policy: 'admin' },
      schema: {
        tags: ['admin', 'privacy'],
        // A built-in id or a loaded plugin's `plugin:<id>`; checked below.
        params: z.object({ id: z.string().max(64) }),
        body: providerUpdateSchema,
        response: { 200: providerListSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const { id } = req.params;
      const { enabled, apiKey } = req.body;
      // Setting or removing a key is a credential change: require a fresh re-auth.
      if (apiKey !== undefined) assertRecentReauth(auth);
      const def = providerDef(id) ?? ctx.plugins.def(id);
      if (!def) throw new HirzError('validation');
      const current = await ctx.providers.get(id);
      const willHaveKey = apiKey === undefined ? !!current?.apiKeyEnc : apiKey !== null;
      const willBeEnabled = enabled ?? current?.enabled ?? false;
      if (def.apiKey === 'required' && willBeEnabled && !willHaveKey) {
        throw new HirzError('provider_key_required');
      }
      if (def.keyFrom) {
        if (apiKey !== undefined) throw new HirzError('validation'); // set the key on the source provider
        if (willBeEnabled && !(await ctx.providers.get(def.keyFrom))?.apiKeyEnc)
          throw new HirzError('provider_key_required');
      }
      await ctx.providers.update(id, { enabled: willBeEnabled, apiKey }, auth.user.id);
      await ctx.audit.append({
        action: 'provider.update',
        actor: auth.user.id,
        target: id,
        // Only whether the key changed, never the key.
        meta: {
          enabled: willBeEnabled,
          ...(apiKey === undefined ? {} : { apiKey: apiKey === null ? 'removed' : 'set' }),
        },
        ipHash: await ctx.ipHash(req.ip),
      });
      return list(ctx, true);
    },
  );

  r.post(
    '/api/v1/admin/providers/reviewed',
    {
      config: { policy: 'admin' },
      schema: { tags: ['admin', 'privacy'], response: { 200: providerListSchema } },
    },
    async (req) => {
      if ((await ctx.meta.get(META.providersReviewed)) === undefined) {
        await ctx.meta.set(META.providersReviewed, String(Date.now()));
        await ctx.audit.append({ action: 'provider.reviewed', actor: req.auth!.user.id });
      }
      return list(ctx, true);
    },
  );
}
