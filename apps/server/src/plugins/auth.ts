import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { API_TOKEN_PREFIX, CSRF_HEADER, HirzError, SESSION_COOKIE } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import type { SessionRow } from '../repos/sessions.ts';
import type { UserRow } from '../repos/users.ts';
import { sha256Hex } from '../repos/cli-devices.ts';
import { tokenAllows } from '../tokens/service.ts';

/**
 * Route authorization policies. Every /api route MUST declare one (enforced at registration and by the
 * authz matrix test).
 * - public:  anyone
 * - session: any valid session, including the admin's session during first-run setup
 * - user:    valid session and setup complete
 * - admin:   `user` + role admin
 * - agent:   a Hirz agent token only (`Bearer hirz_agt_…`, ADR 0024); sessions and CLI tokens are refused
 * - posture: a device check-in token only (`Bearer hirz_pst_…`, ADR 0030 amendment 30b)
 */
export type Policy = 'public' | 'session' | 'user' | 'admin' | 'agent' | 'posture';
export const REAUTH_WINDOW_MS = 5 * 60_000;

export interface AuthState {
  user: UserRow;
  /** For CLI devices a synthetic session: no CSRF token and never re-authenticated (ADR 0020). */
  session: SessionRow;
  /** Set when the request authenticated with a CLI device token. */
  deviceId?: string;
  /** Set when the request authenticated with a personal API token (ADR 0040). */
  apiTokenId?: string;
}

/** The agent behind an `agent`-policy request (ADR 0024). */
export interface AgentAuth {
  agentId: string;
  networkId: string;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    policy?: Policy;
    /** Require a re-authentication within REAUTH_WINDOW_MS. */
    reauth?: boolean;
    /** Also accept CLI device tokens (`Authorization: Bearer hirz_dev_…`, ADR 0020). */
    cli?: boolean;
  }
  interface FastifyRequest {
    auth: AuthState | null;
    agent: AgentAuth | null;
    /** The device behind a `posture`-policy request. */
    postureDevice: string | null;
  }
  interface FastifyInstance {
    /** Every registered API route with its policy (used by the authz matrix test). */
    hirzRoutes: { method: string; url: string; policy: Policy; reauth: boolean; cli: boolean }[];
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
  // Rotate only when the same user signs in again. Signing in as someone else while carrying another
  // user's cookie must never hand back a (fresh-re-auth) session for the cookie's owner: end that
  // session and start one for the user who actually authenticated (ADR 0053).
  let next: { id: string; row: SessionRow };
  if (req.auth && req.auth.user.id === userId) {
    next = await ctx.sessions.rotate(req.auth.session, meta);
  } else {
    if (req.auth) await ctx.sessions.destroy(req.auth.session.idHash);
    next = await ctx.sessions.create(userId, meta);
  }
  const { id, row } = next;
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
  app.decorateRequest('agent', null);
  app.decorateRequest('postureDevice', null);
  const routes: FastifyInstance['hirzRoutes'] = [];
  app.decorate('hirzRoutes', routes);

  app.addHook('onRoute', (route) => {
    const url = route.url;
    if (!url.startsWith('/api/')) return;
    const policy = route.config?.policy;
    if (!policy) throw new Error(`route ${String(route.method)} ${url} has no authorization policy`);
    for (const method of [route.method].flat()) {
      if (method !== 'HEAD')
        routes.push({ method, url, policy, reauth: !!route.config?.reauth, cli: !!route.config?.cli });
    }
  });

  // preValidation: authorization runs before body validation so anonymous callers learn nothing.
  app.addHook('preValidation', async (req) => {
    const policy = req.routeOptions.config.policy;
    if (!policy) return; // static files / non-API

    const bearer = req.headers.authorization;
    if (policy === 'agent') {
      // Agent routes: an agent token and nothing else (no cookies, no CLI tokens).
      req.agent = bearer ? await ctx.networkService.agentAuth(bearer) : null;
      if (!req.agent) throw new HirzError('unauthenticated');
      return;
    }
    if (policy === 'posture') {
      // Device check-ins: a check-in token and nothing else.
      req.postureDevice = bearer ? await ctx.devices.auth(bearer) : null;
      if (!req.postureDevice) throw new HirzError('unauthenticated');
      return;
    }
    if (bearer !== undefined) {
      // Device tokens only work on routes that opt in; everywhere else they count as no credentials.
      if (policy === 'public') return;
      if (bearer.startsWith(`Bearer ${API_TOKEN_PREFIX}`)) {
        const a = await apiTokenAuth(ctx, bearer, await ctx.ipHash(req.ip));
        if (!a) throw new HirzError('unauthenticated');
        const need = tokenAllows({
          method: req.method,
          url: req.routeOptions.url ?? '',
          policy,
          reauth: !!req.routeOptions.config.reauth,
        });
        if (!need || !a.scopes.includes(need)) throw new HirzError('forbidden');
        req.auth = { user: a.user, session: a.session, apiTokenId: a.apiTokenId! };
        return;
      }
      if (!req.routeOptions.config.cli) throw new HirzError('unauthenticated');
      req.auth = await deviceAuth(ctx, bearer, await ctx.ipHash(req.ip));
      if (!req.auth) throw new HirzError('unauthenticated');
      if (policy === 'admin' && req.auth.user.role !== 'admin') throw new HirzError('forbidden');
      if (req.routeOptions.config.reauth) assertRecentReauth(req.auth);
      return;
    }

    const sid = req.cookies[SESSION_COOKIE];
    if (sid) {
      const session = await ctx.sessions.resolve(sid);
      if (session) {
        const user = await ctx.users.byId(session.userId);
        if (user) {
          req.auth = { user, session };
          // Browser use counts as activity for the legacy switch (ADR 0039); CLI/agent tokens don't.
          const now = Date.now();
          if (!user.lastActiveAt || now - user.lastActiveAt > ACTIVE_EVERY_MS) {
            await ctx.users.update(user.id, { lastActiveAt: now });
            user.lastActiveAt = now;
          }
        }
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

const SEEN_EVERY_MS = 60_000;
const ACTIVE_EVERY_MS = 3_600_000;

/** Resolve `Bearer hirz_pat_<token>` to its user and a synthetic, never-re-authenticated session. */
async function apiTokenAuth(
  ctx: AppContext,
  header: string,
  ipHash: string,
): Promise<(AuthState & { scopes: string[] }) | null> {
  const tok = await ctx.apiTokens.resolve(header);
  if (!tok) return null;
  const user = await ctx.users.byId(tok.userId);
  if (!user || !(await ctx.isSetupComplete())) return null;
  const now = Date.now();
  const session: SessionRow = {
    idHash: `token:${tok.id}`,
    userId: user.id,
    csrfToken: '',
    createdAt: now,
    lastSeenAt: now,
    expiresAt: Number.MAX_SAFE_INTEGER,
    reauthAt: null,
    ipHash,
    userAgent: 'hirz-api-token',
  };
  return { user, session, apiTokenId: tok.id, scopes: tok.scopes };
}

/** Resolve `Bearer hirz_dev_<token>` to a user and a synthetic, never-re-authenticated session. */
async function deviceAuth(ctx: AppContext, header: string, ipHash: string): Promise<AuthState | null> {
  const m = /^Bearer (hirz_dev_[A-Za-z0-9_-]{43})$/.exec(header);
  if (!m) return null;
  const device = await ctx.cliDevices.byTokenHash(sha256Hex(m[1]!));
  if (!device) return null;
  const user = await ctx.users.byId(device.userId);
  if (!user || !(await ctx.isSetupComplete())) return null;
  const now = Date.now();
  if (!device.lastSeenAt || now - device.lastSeenAt > SEEN_EVERY_MS)
    await ctx.cliDevices.update(device.id, { lastSeenAt: now });
  const session: SessionRow = {
    idHash: `device:${device.id}`,
    userId: user.id,
    csrfToken: '',
    createdAt: device.enrolledAt ?? device.createdAt,
    lastSeenAt: now,
    expiresAt: Number.MAX_SAFE_INTEGER,
    reauthAt: null,
    ipHash,
    userAgent: 'hirz-cli',
  };
  return { user, session, deviceId: device.id };
}
