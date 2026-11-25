import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { generateSecret, generateURI, verify } from 'otplib';
import { hashPassword, verifyPassword } from '@hirz/crypto';
import {
  HirzError,
  passwordLoginSchema,
  setPasswordSchema,
  totpEnrollResponseSchema,
  totpVerifySchema,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { assertCredentialChangeAllowed, startSession } from '../plugins/auth.ts';
import type { Backoff } from '../plugins/backoff.ts';
import type { UserRow } from '../repos/users.ts';

/** otplib's TOTP result carries the matched time step; used for replay protection. */
const stepOf = (res: object): number =>
  (res as { timeStep?: number }).timeStep ?? Math.floor(Date.now() / 30_000);

const aad = (userId: string, column: 'totp_secret_enc' | 'totp_pending_enc') => ({
  table: 'password_credentials',
  column,
  rowId: userId,
});

// Constant work for unknown handles so timing doesn't reveal which handles exist.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hashPassword('hirz-timing-equalizer-not-a-password'));

/**
 * Check password + TOTP for a user. TOTP is mandatory for password sign-in (password is the fallback
 * for contexts without WebAuthn, never a single factor). Rejects replayed TOTP steps.
 */
export async function verifyPasswordAndTotp(
  ctx: AppContext,
  user: UserRow | undefined,
  password: string,
  totp: string | undefined,
): Promise<UserRow> {
  const cred = user ? await ctx.credentials.passwordFor(user.id) : undefined;
  const ok = await verifyPassword(cred?.hashArgon2id ?? (await getDummyHash()), password);
  if (!user || !cred?.hashArgon2id || !ok || !cred.totpEnabledAt || !cred.totpSecretEnc) {
    throw new HirzError('invalid_credentials');
  }
  if (!totp) throw new HirzError('totp_required');
  const secret = await ctx.decryptFor(user, cred.totpSecretEnc, aad(user.id, 'totp_secret_enc'));
  const res = await verify({ secret, token: totp, epochTolerance: 30 });
  if (!res.valid || (cred.totpLastStep !== null && stepOf(res) <= cred.totpLastStep)) {
    throw new HirzError('invalid_credentials');
  }
  await ctx.credentials.upsertPassword(user.id, { totpLastStep: stepOf(res) });
  return user;
}

export function passwordRoutes(app: FastifyInstance, ctx: AppContext, backoff: Backoff): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.put(
    '/api/v1/auth/password',
    { config: { policy: 'session' }, schema: { tags: ['auth'], body: setPasswordSchema } },
    async (req) => {
      const auth = req.auth!;
      await assertCredentialChangeAllowed(ctx, auth);
      await ctx.credentials.upsertPassword(auth.user.id, {
        hashArgon2id: await hashPassword(req.body.password),
      });
      await ctx.audit.append({
        action: 'auth.password_set',
        actor: auth.user.id,
        ipHash: auth.session.ipHash,
      });
      return { ok: true };
    },
  );

  r.post(
    '/api/v1/auth/totp/enroll',
    {
      config: { policy: 'session' },
      schema: { tags: ['auth'], response: { 200: totpEnrollResponseSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      await assertCredentialChangeAllowed(ctx, auth);
      const secret = generateSecret();
      const pending = await ctx.encryptFor(auth.user, secret, aad(auth.user.id, 'totp_pending_enc'));
      await ctx.credentials.upsertPassword(auth.user.id, { totpPendingEnc: pending });
      return { secret, otpauthUrl: generateURI({ secret, issuer: 'Hirz', label: auth.user.handle }) };
    },
  );

  r.post(
    '/api/v1/auth/totp/verify',
    { config: { policy: 'session' }, schema: { tags: ['auth'], body: totpVerifySchema } },
    async (req) => {
      const auth = req.auth!;
      await assertCredentialChangeAllowed(ctx, auth);
      const cred = await ctx.credentials.passwordFor(auth.user.id);
      if (!cred?.totpPendingEnc) throw new HirzError('bad_request', 'no pending TOTP enrollment');
      const secret = await ctx.decryptFor(
        auth.user,
        cred.totpPendingEnc,
        aad(auth.user.id, 'totp_pending_enc'),
      );
      const res = await verify({ secret, token: req.body.code, epochTolerance: 30 });
      if (!res.valid) throw new HirzError('invalid_credentials', 'code does not match');
      await ctx.credentials.upsertPassword(auth.user.id, {
        totpSecretEnc: await ctx.encryptFor(auth.user, secret, aad(auth.user.id, 'totp_secret_enc')),
        totpPendingEnc: null,
        totpEnabledAt: Date.now(),
        totpLastStep: stepOf(res),
      });
      await ctx.audit.append({
        action: 'auth.totp_enrolled',
        actor: auth.user.id,
        ipHash: auth.session.ipHash,
      });
      return { ok: true, setupComplete: await ctx.isSetupComplete() };
    },
  );

  r.post(
    '/api/v1/auth/password/login',
    {
      config: { policy: 'public', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags: ['auth'], body: passwordLoginSchema },
    },
    async (req, reply) => {
      const ipHash = await ctx.ipHash(req.ip);
      const keys = [`ip:${ipHash}`, `pw:${ipHash}:${req.body.handle}`];
      backoff.check(...keys);
      const user = await ctx.users.byHandle(req.body.handle);
      let verified: UserRow;
      try {
        verified = await verifyPasswordAndTotp(ctx, user, req.body.password, req.body.totp);
      } catch (e) {
        // A missing TOTP after a correct password is a prompt, not a failure.
        if (!(e instanceof HirzError && e.code === 'totp_required')) {
          backoff.fail(...keys);
          await ctx.audit.append({ action: 'auth.login_failed', ipHash, meta: { method: 'password' } });
        }
        throw e;
      }
      backoff.succeed(...keys);
      const session = await startSession(ctx, req, reply, verified.id);
      await ctx.users.update(verified.id, { lastActiveAt: Date.now() });
      await ctx.audit.append({
        action: 'auth.login',
        actor: verified.id,
        ipHash,
        meta: { method: 'password' },
      });
      return { csrfToken: session.csrfToken };
    },
  );
}

export const reauthBody = z.union([
  z.object({
    method: z.literal('passkey'),
    response: z.custom<object>((v) => typeof v === 'object' && v !== null),
  }),
  z.object({
    method: z.literal('password'),
    password: z.string().min(1).max(256),
    totp: totpVerifySchema.shape.code,
  }),
]);
