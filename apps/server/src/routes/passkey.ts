import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { newId } from '@hirz/db';
import { HirzError } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { assertCredentialChangeAllowed, startSession } from '../plugins/auth.ts';
import type { Backoff } from '../plugins/backoff.ts';
import type { ChallengeKind } from '../repos/challenges.ts';

const CHALLENGE_COOKIE = 'hirz_chal';
const isObj = (v: unknown) => typeof v === 'object' && v !== null;
export const registrationResponse = z.custom<RegistrationResponseJSON>(isObj, 'invalid WebAuthn response');
export const authenticationResponse = z.custom<AuthenticationResponseJSON>(
  isObj,
  'invalid WebAuthn response',
);

export async function issueChallenge(
  ctx: AppContext,
  reply: FastifyReply,
  kind: ChallengeKind,
  challenge: string,
  userId?: string,
) {
  const id = await ctx.challenges.create(kind, challenge, userId);
  void reply.setCookie(CHALLENGE_COOKIE, id, {
    httpOnly: true,
    secure: ctx.config.secureCookies,
    sameSite: 'strict',
    path: '/api/v1/auth',
    maxAge: 300,
  });
}

export async function takeChallenge(
  ctx: AppContext,
  req: FastifyRequest,
  reply: FastifyReply,
  kind: ChallengeKind,
) {
  const id = req.cookies[CHALLENGE_COOKIE];
  void reply.clearCookie(CHALLENGE_COOKIE, { path: '/api/v1/auth' });
  const c = id ? await ctx.challenges.consume(id, kind) : undefined;
  if (!c) throw new HirzError('challenge_expired');
  return c;
}

/** Verify an assertion against a stored credential; shared by login and re-auth. */
export async function verifyPasskeyAssertion(
  ctx: AppContext,
  response: AuthenticationResponseJSON,
  expectedChallenge: string,
) {
  const cred = await ctx.credentials.passkeyByCredentialId(response.id);
  if (!cred) throw new HirzError('invalid_credentials');
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: ctx.config.origin,
      expectedRPID: ctx.config.rpId,
      requireUserVerification: true,
      credential: {
        id: cred.credentialId,
        publicKey: new Uint8Array(cred.publicKey),
        counter: cred.counter,
        transports: cred.transports as AuthenticatorTransport[],
      },
    });
  } catch {
    throw new HirzError('invalid_credentials');
  }
  if (!verification.verified) throw new HirzError('invalid_credentials');
  await ctx.credentials.touchPasskey(cred.id, verification.authenticationInfo.newCounter);
  return cred;
}

export function passkeyRoutes(app: FastifyInstance, ctx: AppContext, backoff: Backoff): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const strict = { max: 20, timeWindow: '1 minute' };

  r.post(
    '/api/v1/auth/passkey/register/options',
    { config: { policy: 'session' }, schema: { tags: ['auth'] } },
    async (req, reply) => {
      const { user } = req.auth!;
      await assertCredentialChangeAllowed(ctx, req.auth!);
      const existing = await ctx.credentials.passkeysFor(user.id);
      const options = await generateRegistrationOptions({
        rpName: 'Hirz',
        rpID: ctx.config.rpId,
        userName: user.handle,
        userDisplayName: user.displayName,
        userID: new TextEncoder().encode(user.id),
        attestationType: 'none',
        excludeCredentials: existing.map((c) => ({
          id: c.credentialId,
          transports: c.transports as AuthenticatorTransport[],
        })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      });
      await issueChallenge(ctx, reply, 'register', options.challenge, user.id);
      return options;
    },
  );

  r.post(
    '/api/v1/auth/passkey/register/verify',
    {
      config: { policy: 'session' },
      schema: {
        tags: ['auth'],
        body: z.object({ response: registrationResponse, name: z.string().trim().min(1).max(60).optional() }),
      },
    },
    async (req, reply) => {
      const auth = req.auth!;
      await assertCredentialChangeAllowed(ctx, auth);
      const c = await takeChallenge(ctx, req, reply, 'register');
      if (c.userId !== auth.user.id) throw new HirzError('challenge_expired');
      let v;
      try {
        v = await verifyRegistrationResponse({
          response: req.body.response,
          expectedChallenge: c.challenge,
          expectedOrigin: ctx.config.origin,
          expectedRPID: ctx.config.rpId,
          requireUserVerification: true,
        });
      } catch {
        throw new HirzError('webauthn_failed');
      }
      if (!v.verified) throw new HirzError('webauthn_failed');
      const { credential } = v.registrationInfo;
      const prfSupported = req.body.response.clientExtensionResults?.prf?.enabled === true;
      const id = newId('wac');
      await ctx.credentials.addPasskey({
        id,
        userId: auth.user.id,
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports ?? [],
        prfSupported,
        name: req.body.name ?? 'Passkey',
        createdAt: Date.now(),
        lastUsedAt: null,
      });
      await ctx.audit.append({
        action: 'auth.passkey_added',
        actor: auth.user.id,
        target: id,
        ipHash: auth.session.ipHash,
        meta: { prfSupported },
      });
      return { id, prfSupported, setupComplete: await ctx.isSetupComplete() };
    },
  );

  r.post(
    '/api/v1/auth/passkey/login/options',
    { config: { policy: 'public', rateLimit: strict }, schema: { tags: ['auth'] } },
    async (_req, reply) => {
      const options = await generateAuthenticationOptions({
        rpID: ctx.config.rpId,
        userVerification: 'required',
        allowCredentials: [],
      });
      await issueChallenge(ctx, reply, 'login', options.challenge);
      return options;
    },
  );

  r.post(
    '/api/v1/auth/passkey/login/verify',
    {
      config: { policy: 'public', rateLimit: strict },
      schema: { tags: ['auth'], body: z.object({ response: authenticationResponse }) },
    },
    async (req, reply) => {
      const ipHash = await ctx.ipHash(req.ip);
      backoff.check(`ip:${ipHash}`);
      const c = await takeChallenge(ctx, req, reply, 'login');
      let cred;
      try {
        cred = await verifyPasskeyAssertion(ctx, req.body.response, c.challenge);
      } catch (e) {
        backoff.fail(`ip:${ipHash}`);
        await ctx.audit.append({ action: 'auth.login_failed', ipHash, meta: { method: 'passkey' } });
        throw e;
      }
      backoff.succeed(`ip:${ipHash}`);
      const session = await startSession(ctx, req, reply, cred.userId);
      await ctx.users.update(cred.userId, { lastActiveAt: Date.now() });
      await ctx.audit.append({
        action: 'auth.login',
        actor: cred.userId,
        ipHash,
        meta: { method: 'passkey' },
      });
      return { csrfToken: session.csrfToken };
    },
  );
}
