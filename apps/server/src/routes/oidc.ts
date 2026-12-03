import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HirzError, oidcStatusSchema } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import type { OidcFlow } from '../oidc/service.ts';
import { startSession } from '../plugins/auth.ts';

const FLOW_COOKIE = 'hirz_oidc';
const FLOW_PATH = '/api/v1/auth/oidc';
const flowSchema = z.object({
  mode: z.enum(['login', 'link']),
  state: z.string().min(1).max(200),
  nonce: z.string().min(1).max(200),
  verifier: z.string().min(43).max(128),
});

/** OIDC sign-in and account linking (PLAN §10, ADR 0038). */
export function oidcRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const S = ctx.oidc;

  const begin = async (reply: FastifyReply, mode: OidcFlow['mode'], userId?: string) => {
    const { url, flow } = await S.start(mode);
    const id = await ctx.challenges.create('oidc', JSON.stringify(flow), userId);
    // Lax, not Strict: the provider sends the browser back with a cross-site top-level navigation.
    void reply.setCookie(FLOW_COOKIE, id, {
      httpOnly: true,
      secure: ctx.config.secureCookies,
      sameSite: 'lax',
      path: FLOW_PATH,
      maxAge: 300,
    });
    return url;
  };

  r.get(
    '/api/v1/auth/oidc',
    { config: { policy: 'public' }, schema: { tags: ['auth'], response: { 200: oidcStatusSchema } } },
    async (req) => {
      const linked = req.auth && S.enabled ? await S.linked(req.auth.user.id) : null;
      return {
        enabled: S.enabled,
        name: S.enabled ? S.name : null,
        linked: req.auth ? linked !== null : null,
        linkedAt: linked?.createdAt ?? null,
        lastUsedAt: linked?.lastUsedAt ?? null,
      };
    },
  );

  r.get(
    '/api/v1/auth/oidc/login',
    {
      config: { policy: 'public', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags: ['auth'] },
    },
    async (_req, reply) => {
      if (!S.enabled || !(await ctx.isSetupComplete())) throw new HirzError('not_found');
      try {
        return reply.redirect(await begin(reply, 'login'), 302);
      } catch (e) {
        if (e instanceof HirzError) throw e;
        logProviderError(app, e);
        return reply.redirect('/login?oidc=unavailable', 302);
      }
    },
  );

  r.post(
    '/api/v1/auth/oidc/link',
    {
      config: { policy: 'user', reauth: true },
      schema: { tags: ['auth'], response: { 200: z.object({ url: z.string() }) } },
    },
    async (req, reply) => {
      if (!S.enabled) throw new HirzError('not_found');
      try {
        return { url: await begin(reply, 'link', req.auth!.user.id) };
      } catch (e) {
        if (e instanceof HirzError) throw e;
        logProviderError(app, e);
        throw new HirzError('upstream_failed');
      }
    },
  );

  r.delete(
    '/api/v1/auth/oidc/identity',
    {
      config: { policy: 'user', reauth: true },
      schema: { tags: ['auth'], response: { 200: oidcStatusSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      if (await S.unlink(auth.user.id))
        await ctx.audit.append({
          action: 'auth.oidc_unlinked',
          actor: auth.user.id,
          ipHash: auth.session.ipHash,
        });
      return {
        enabled: S.enabled,
        name: S.enabled ? S.name : null,
        linked: false,
        linkedAt: null,
        lastUsedAt: null,
      };
    },
  );

  r.get(
    '/api/v1/auth/oidc/callback',
    {
      config: { policy: 'public', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: { tags: ['auth'] },
    },
    async (req, reply) => {
      if (!S.enabled) throw new HirzError('not_found');
      const ipHash = await ctx.ipHash(req.ip);
      const id = req.cookies[FLOW_COOKIE];
      void reply.clearCookie(FLOW_COOKIE, { path: FLOW_PATH });
      const stored = id ? await ctx.challenges.consume(id, 'oidc') : undefined;
      const parsed = stored ? flowSchema.safeParse(JSON.parse(stored.challenge)) : undefined;
      if (!stored || !parsed?.success) return reply.redirect('/login?oidc=expired', 302);
      const flow = parsed.data;
      const back = flow.mode === 'link' ? '/settings' : '/login';
      const fail = async (reason: string) => {
        await ctx.audit.append({
          action: flow.mode === 'link' ? 'auth.oidc_link_failed' : 'auth.login_failed',
          actor: flow.mode === 'link' ? (stored.userId ?? undefined) : undefined,
          ipHash,
          meta: { method: 'oidc', reason },
        });
        return reply.redirect(`${back}?oidc=${reason}`, 302);
      };
      if (typeof (req.query as Record<string, unknown>).error === 'string') return fail('denied');

      let who: { issuer: string; subject: string };
      try {
        who = await S.finish(new URL(req.url, 'http://x').search, flow);
      } catch (e) {
        logProviderError(app, e);
        return fail('failed');
      }

      if (flow.mode === 'link') {
        // The same signed-in user who started linking must finish it.
        if (!req.auth || req.auth.user.id !== stored.userId) return fail('failed');
        try {
          await S.link(req.auth.user.id, who.issuer, who.subject);
        } catch (e) {
          if (e instanceof HirzError && e.code === 'conflict') return fail('taken');
          throw e;
        }
        await ctx.audit.append({ action: 'auth.oidc_linked', actor: req.auth.user.id, ipHash });
        return reply.redirect('/settings?oidc=linked', 302);
      }

      const userId = await S.userFor(who.issuer, who.subject);
      const user = userId ? await ctx.users.byId(userId) : undefined;
      if (!user) return fail('unlinked');
      // An OIDC sign-in is a session, not a re-auth: sensitive actions still ask for a passkey or password.
      await startSession(ctx, req, reply, user.id, { reauth: false });
      await S.touch(who.issuer, who.subject);
      await ctx.users.update(user.id, { lastActiveAt: Date.now() });
      await ctx.audit.append({ action: 'auth.login', actor: user.id, ipHash, meta: { method: 'oidc' } });
      return reply.redirect('/', 302);
    },
  );
}

/** Log a provider failure without the URL (it can carry the code) or token bodies. */
function logProviderError(app: FastifyInstance, e: unknown): void {
  const err = e as { name?: string; code?: string };
  app.log.warn({ err: { name: err.name, code: err.code } }, 'oidc provider call failed');
}
