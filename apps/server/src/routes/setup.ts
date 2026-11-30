import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { generateKey, toBase64Url, wrapKey, zeroize } from '@hirz/crypto';
import { newId } from '@hirz/db';
import {
  confirmKeyBackupSchema,
  HirzError,
  setupRequestSchema,
  setupStatusSchema,
  type Locale,
  type SetupStatus,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { startSession } from '../plugins/auth.ts';
import { META } from '../repos/meta.ts';

function codeMatches(expected: string | undefined, given: string): boolean {
  if (!expected) return false;
  const a = Buffer.from(expected.toUpperCase());
  const b = Buffer.from(given.trim().toUpperCase());
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Insert a user with a fresh wrapped DEK (setup wizard, invites). Returns the new id. */
export async function createUser(
  ctx: AppContext,
  u: { handle: string; displayName: string; locale: Locale; timezone?: string; role: 'admin' | 'user' },
): Promise<string> {
  const id = newId('usr');
  const dek = await generateKey();
  const dekWrapped = Buffer.from(await wrapKey(ctx.keys.kek, dek, { table: 'users', rowId: id }));
  await zeroize(dek);
  await ctx.users.insert({
    id,
    handle: u.handle,
    displayName: u.displayName,
    role: u.role,
    locale: u.locale,
    timezone: u.timezone ?? 'UTC',
    theme: 'system',
    numerals: 'latn',
    threatProfile: 'everyday',
    dekWrapped,
    csSalt: null,
    csMode: 'none',
    settingsJson: {},
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
  });
  return id;
}

export async function setupStatus(ctx: AppContext): Promise<SetupStatus> {
  const complete = await ctx.isSetupComplete();
  const admin = await ctx.users.firstAdmin();
  const confirmed = (await ctx.meta.get(META.keyBackupConfirmedAt)) !== undefined;
  return {
    setupComplete: complete,
    masterKeyBackupPending: !!admin && !confirmed,
    masterKeyBackupConfirmed: confirmed,
    masterKeyGenerated: ctx.masterKey.source === 'data-dir',
    publicUrl: ctx.config.publicUrl,
    secureContext: ctx.config.secureCookies || ctx.config.rpId === 'localhost',
    demoMode: ctx.config.demoMode,
  };
}

export function setupRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/api/v1/setup/status',
    { config: { policy: 'public' }, schema: { tags: ['setup'], response: { 200: setupStatusSchema } } },
    async () => setupStatus(ctx),
  );

  r.post(
    '/api/v1/setup',
    {
      config: { policy: 'public', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['setup'], body: setupRequestSchema },
    },
    async (req, reply) => {
      if (await ctx.isSetupComplete()) throw new HirzError('setup_already_complete');
      if (!codeMatches(ctx.setupCode, req.body.setupCode)) {
        await ctx.audit.append({ action: 'setup.code_rejected', ipHash: await ctx.ipHash(req.ip) });
        throw new HirzError('invalid_credentials', 'invalid setup code');
      }
      const existing = await ctx.users.firstAdmin();
      if (existing) {
        if (await ctx.credentials.hasUsableCredential(existing.id)) {
          throw new HirzError('conflict', 'admin already exists; sign in to finish setup');
        }
        // Half-created admin (no credential yet): replace it so the owner can't get locked out (ADR 0007).
        await ctx.users.delete(existing.id);
        await ctx.audit.append({ action: 'setup.admin_replaced', target: existing.id });
      }
      const id = await createUser(ctx, { ...req.body, role: 'admin' });
      req.auth = null;
      const session = await startSession(ctx, req, reply, id);
      await ctx.audit.append({
        action: 'setup.admin_created',
        actor: id,
        target: id,
        ipHash: session.ipHash,
        meta: { locale: req.body.locale },
      });
      return { userId: id, csrfToken: session.csrfToken };
    },
  );

  r.get(
    '/api/v1/setup/master-key',
    {
      config: { policy: 'session' },
      schema: { tags: ['setup'], response: { 200: z.object({ masterKey: z.string() }) } },
    },
    async (req) => {
      const auth = req.auth!;
      if (auth.user.role !== 'admin') throw new HirzError('forbidden');
      if (await ctx.isSetupComplete()) throw new HirzError('setup_already_complete');
      if (ctx.masterKey.source !== 'data-dir')
        throw new HirzError('not_found', 'master key was provided by the operator');
      if ((await ctx.meta.get(META.keyBackupConfirmedAt)) !== undefined) throw new HirzError('conflict');
      await ctx.audit.append({
        action: 'setup.master_key_viewed',
        actor: auth.user.id,
        ipHash: auth.session.ipHash,
      });
      return { masterKey: toBase64Url(ctx.masterKey.key) };
    },
  );

  r.post(
    '/api/v1/setup/confirm-key-backup',
    {
      config: { policy: 'session' },
      schema: { tags: ['setup'], body: confirmKeyBackupSchema, response: { 200: setupStatusSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      if (auth.user.role !== 'admin') throw new HirzError('forbidden');
      if (ctx.masterKey.source === 'data-dir') {
        const expected = toBase64Url(ctx.masterKey.key).slice(-6);
        if (req.body.lastSix !== expected)
          throw new HirzError('validation', 'confirmation does not match the key');
      }
      if ((await ctx.meta.get(META.keyBackupConfirmedAt)) === undefined) {
        await ctx.meta.set(META.keyBackupConfirmedAt, String(Date.now()));
        await ctx.audit.append({
          action: 'setup.master_key_backup_confirmed',
          actor: auth.user.id,
          ipHash: auth.session.ipHash,
        });
      }
      const status = await setupStatus(ctx);
      if (status.setupComplete) await ctx.audit.append({ action: 'setup.complete', actor: auth.user.id });
      return status;
    },
  );
}
