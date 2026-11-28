import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  generateAuthenticationOptions,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
} from '@simplewebauthn/server';
import { HirzError, meResponseSchema, patchMeSchema, SESSION_COOKIE, type MeResponse } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { REAUTH_WINDOW_MS, sessionCookieOptions, startSession, type AuthState } from '../plugins/auth.ts';
import type { Backoff } from '../plugins/backoff.ts';
import { toApiUser } from '../repos/users.ts';
import { issueChallenge, takeChallenge, verifyPasskeyAssertion } from './passkey.ts';
import { reauthBody, verifyPasswordAndTotp } from './password.ts';

async function meResponse(ctx: AppContext, auth: AuthState): Promise<MeResponse> {
  const passkeys = await ctx.credentials.passkeysFor(auth.user.id);
  const pw = await ctx.credentials.passwordFor(auth.user.id);
  return {
    user: toApiUser(auth.user),
    csrfToken: auth.session.csrfToken,
    security: {
      passkeys: passkeys.map((p) => ({
        id: p.id,
        credentialId: p.credentialId,
        name: p.name,
        prfSupported: p.prfSupported,
        createdAt: p.createdAt,
      })),
      passwordEnabled: !!pw?.hashArgon2id,
      totpEnabled: !!pw?.totpEnabledAt,
    },
    reauthValidUntil: auth.session.reauthAt ? auth.session.reauthAt + REAUTH_WINDOW_MS : null,
  };
}

export function sessionRoutes(app: FastifyInstance, ctx: AppContext, backoff: Backoff): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/v1/me',
    { config: { policy: 'session' }, schema: { tags: ['me'], response: { 200: meResponseSchema } } },
    async (req) => meResponse(ctx, req.auth!),
  );

  r.patch(
    '/api/v1/me',
    {
      config: { policy: 'session' },
      schema: { tags: ['me'], body: patchMeSchema, response: { 200: meResponseSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      await ctx.users.update(auth.user.id, req.body);
      const user = (await ctx.users.byId(auth.user.id))!;
      return meResponse(ctx, { ...auth, user });
    },
  );

  r.post(
    '/api/v1/auth/logout',
    { config: { policy: 'session' }, schema: { tags: ['auth'] } },
    async (req, reply) => {
      const auth = req.auth!;
      await ctx.sessions.destroy(auth.session.idHash);
      void reply.clearCookie(SESSION_COOKIE, { ...sessionCookieOptions(ctx), maxAge: undefined });
      await ctx.audit.append({ action: 'auth.logout', actor: auth.user.id, ipHash: auth.session.ipHash });
      return { ok: true };
    },
  );

  r.post(
    '/api/v1/auth/reauth/options',
    { config: { policy: 'user' }, schema: { tags: ['auth'] } },
    async (req, reply) => {
      const { user } = req.auth!;
      const creds = await ctx.credentials.passkeysFor(user.id);
      if (creds.length === 0) throw new HirzError('bad_request', 'no passkeys registered');
      const options = await generateAuthenticationOptions({
        rpID: ctx.config.rpId,
        userVerification: 'required',
        allowCredentials: creds.map((c) => ({
          id: c.credentialId,
          transports: c.transports as AuthenticatorTransport[],
        })),
      });
      await issueChallenge(ctx, reply, 'reauth', options.challenge, user.id);
      return options;
    },
  );

  r.post(
    '/api/v1/auth/reauth',
    {
      config: { policy: 'user', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags: ['auth'], body: reauthBody },
    },
    async (req, reply) => {
      const auth = req.auth!;
      const key = `reauth:${auth.user.id}`;
      backoff.check(key);
      try {
        if (req.body.method === 'passkey') {
          const c = await takeChallenge(ctx, req, reply, 'reauth');
          if (c.userId !== auth.user.id) throw new HirzError('challenge_expired');
          const cred = await verifyPasskeyAssertion(
            ctx,
            req.body.response as AuthenticationResponseJSON,
            c.challenge,
          );
          if (cred.userId !== auth.user.id) throw new HirzError('invalid_credentials');
        } else {
          await verifyPasswordAndTotp(ctx, auth.user, req.body.password, req.body.totp);
        }
      } catch (e) {
        backoff.fail(key);
        await ctx.audit.append({
          action: 'auth.reauth_failed',
          actor: auth.user.id,
          ipHash: auth.session.ipHash,
        });
        throw e;
      }
      backoff.succeed(key);
      const session = await startSession(ctx, req, reply, auth.user.id, { reauth: true });
      await ctx.audit.append({
        action: 'auth.reauth',
        actor: auth.user.id,
        ipHash: session.ipHash,
        meta: { method: req.body.method },
      });
      return { csrfToken: session.csrfToken, reauthValidUntil: session.reauthAt! + REAUTH_WINDOW_MS };
    },
  );
}
