import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CSRF_HEADER, HirzError, SESSION_COOKIE } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import type { SessionRow } from '../repos/sessions.ts';
import type { UserRow } from '../repos/users.ts';

/**
 * Route authorization policies. Every /api route MUST declare one (enforced at registration and by the
 * authz matrix test).
 * - public:  anyone
 * - session: any valid session, including the admin's session during first-run setup
 * - user:    valid session and setup complete
 * - admin:   `user` + role admin
 */
export type Policy = 'public' | 'session' | 'user' | 'admin';
export const REAUTH_WINDOW_MS = 5 * 60_000;

export interface AuthState {
  user: UserRow;
  session: SessionRow;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    policy?: Policy;
    /** Require a re-authentication within REAUTH_WINDOW_MS. */
    reauth?: boolean;
  }
  interface FastifyRequest {
    auth: AuthState | null;
  }
  interface FastifyInstance {
    /** Every registered API route with its policy (used by the authz matrix test). */
    hirzRoutes: { method: string; url: string; policy: Policy; reauth: boolean }[];
  }
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export function sessionCookieOptions(ctx: AppContext) {
  return {
    httpOnly: true,
    secure: ctx.config.secureCookies,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: ctx.config.sessionAbsoluteSeconds,
  };
}

export async function startSession(
  ctx: AppContext,
  req: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  opts: { reauth?: boolean } = {},
): Promise<SessionRow> {
  const meta = {
    ipHash: await ctx.ipHash(req.ip),
    userAgent: req.headers['user-agent'],
    reauth: opts.reauth ?? true,
  };
  const { id, row } = req.auth
    ? await ctx.sessions.rotate(req.auth.session, meta)
    : await ctx.sessions.create(userId, meta);
  void reply.setCookie(SESSION_COOKIE, id, sessionCookieOptions(ctx));
  return row;
}

export function assertRecentReauth(auth: AuthState): void {
  const at = auth.session.reauthAt;
  if (!at || Date.now() - at > REAUTH_WINDOW_MS) throw new HirzError('reauth_required');
}

/** Credential changes need a fresh re-auth once setup is complete (during setup the session is fresh). */
export async function assertCredentialChangeAllowed(ctx: AppContext, auth: AuthState): Promise<void> {
  if (await ctx.isSetupComplete()) assertRecentReauth(auth);
}

export function registerAuth(app: FastifyInstance, ctx: AppContext): void {
  app.decorateRequest('auth', null);
  const routes: FastifyInstance['hirzRoutes'] = [];
  app.decorate('hirzRoutes', routes);

  app.addHook('onRoute', (route) => {
    const url = route.url;
    if (!url.startsWith('/api/')) return;
    const policy = route.config?.policy;
    if (!policy) throw new Error(`route ${String(route.method)} ${url} has no authorization policy`);
    for (const method of [route.method].flat()) {
      if (method !== 'HEAD') routes.push({ method, url, policy, reauth: !!route.config?.reauth });
    }
  });

  // preValidation: authorization runs before body validation so anonymous callers learn nothing.
  app.addHook('preValidation', async (req) => {
    const policy = req.routeOptions.config.policy;
    if (!policy) return; // static files / non-API

    const sid = req.cookies[SESSION_COOKIE];
    if (sid) {
      const session = await ctx.sessions.resolve(sid);
      if (session) {
        const user = await ctx.users.byId(session.userId);
        if (user) req.auth = { user, session };
      }
    }

    // CSRF layer 2 (ADR 0002): session-bearing state changes need the synchronizer token.
    if (req.auth && !SAFE.has(req.method)) {
      const token = req.headers[CSRF_HEADER];
      if (typeof token !== 'string' || token !== req.auth.session.csrfToken) {
        // Public routes don't need the session: ignore it instead of failing (e.g. login after reload).
        if (policy === 'public') req.auth = null;
        else throw new HirzError('csrf_invalid');
      }
    }

    if (policy === 'public') return;
    if (!req.auth) throw new HirzError('unauthenticated');
    if (policy !== 'session' && !(await ctx.isSetupComplete())) throw new HirzError('setup_required');
    if (policy === 'admin' && req.auth.user.role !== 'admin') throw new HirzError('forbidden');
    if (req.routeOptions.config.reauth) assertRecentReauth(req.auth);
  });
}
