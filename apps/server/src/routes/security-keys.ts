import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { newId } from '@hirz/db';
import {
  HirzError,
  keyEnrollmentsSchema,
  MAX_SECURITY_KEYS,
  securityKeyCreateSchema,
  securityKeyListSchema,
  securityKeySchema,
  securityKeyUpdateSchema,
} from '@hirz/shared';
import { listSecurityKeys } from '../accounts/keys.ts';
import type { AppContext } from '../context.ts';
import type { AuthState } from '../plugins/auth.ts';
import { keyLocationAad, type SecurityKeyRow } from '../repos/security-keys.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });

/** Security key and passkey provider inventory (PLAN §2.3, ADR 0022). Scoped to the signed-in user. */
export function securityKeyRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  const seal = async (auth: AuthState, id: string, location: string) =>
    location ? ctx.encryptFor(auth.user, location, keyLocationAad(id)) : null;

  const list = (auth: AuthState) => listSecurityKeys(ctx, auth.user);
  const one = async (auth: AuthState, id: string) => {
    const k = (await list(auth)).find((x) => x.id === id);
    if (!k) throw new HirzError('not_found');
    return k;
  };
  const owned = async (auth: AuthState, id: string) => {
    const row = await ctx.securityKeys.ownedBy(auth.user.id, id);
    if (!row) throw new HirzError('not_found');
    return row;
  };
  /** Every account id must be the caller's own. */
  const checkAccounts = async (auth: AuthState, ids: string[]) => {
    if (ids.length === 0) return;
    const mine = new Set((await ctx.accounts.forUser(auth.user.id)).map((a) => a.id));
    if (!ids.every((id) => mine.has(id))) throw new HirzError('validation');
  };

  r.get(
    '/api/v1/security-keys',
    {
      config: { policy: 'user' },
      schema: { tags: ['accounts'], response: { 200: securityKeyListSchema } },
    },
    async (req) => ({ keys: await list(req.auth!) }),
  );

  r.post(
    '/api/v1/security-keys',
    {
      config: { policy: 'user', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: { tags: ['accounts'], body: securityKeyCreateSchema, response: { 200: securityKeySchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const b = req.body;
      if ((await ctx.securityKeys.forUser(auth.user.id)).length >= MAX_SECURITY_KEYS)
        throw new HirzError('conflict');
      await checkAccounts(auth, b.accountIds ?? []);
      const now = Date.now();
      const id = newId('key');
      const row: SecurityKeyRow = {
        id,
        userId: auth.user.id,
        kind: b.kind,
        label: b.label,
        model: b.model || null,
        locationEnc: await seal(auth, id, b.location ?? ''),
        addedAt: now,
        updatedAt: now,
      };
      await ctx.securityKeys.insert(row);
      if (b.accountIds?.length) await ctx.securityKeys.setEnrollments(auth.user.id, id, b.accountIds);
      await ctx.audit.append({
        action: 'security_key.add',
        actor: auth.user.id,
        target: id,
        meta: { kind: b.kind },
      });
      return one(auth, id);
    },
  );

  r.patch(
    '/api/v1/security-keys/:id',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['accounts'],
        params: idParams,
        body: securityKeyUpdateSchema,
        response: { 200: securityKeySchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const row = await owned(auth, req.params.id);
      const b = req.body;
      const patch: Partial<SecurityKeyRow> = { updatedAt: Date.now() };
      if (b.label !== undefined) patch.label = b.label;
      if (b.model !== undefined) patch.model = b.model || null;
      if (b.location !== undefined) patch.locationEnc = await seal(auth, row.id, b.location);
      await ctx.securityKeys.update(row.id, patch);
      await ctx.audit.append({ action: 'security_key.update', actor: auth.user.id, target: row.id });
      return one(auth, row.id);
    },
  );

  r.put(
    '/api/v1/security-keys/:id/accounts',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['accounts'],
        params: idParams,
        body: keyEnrollmentsSchema,
        response: { 200: securityKeySchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const row = await owned(auth, req.params.id);
      await checkAccounts(auth, req.body.accountIds);
      await ctx.securityKeys.setEnrollments(auth.user.id, row.id, req.body.accountIds);
      await ctx.securityKeys.update(row.id, { updatedAt: Date.now() });
      await ctx.audit.append({
        action: 'security_key.enrollments',
        actor: auth.user.id,
        target: row.id,
        meta: { accounts: new Set(req.body.accountIds).size },
      });
      return one(auth, row.id);
    },
  );

  r.delete(
    '/api/v1/security-keys/:id',
    { config: { policy: 'user' }, schema: { tags: ['accounts'], params: idParams } },
    async (req, reply) => {
      const auth = req.auth!;
      const row = await owned(auth, req.params.id);
      await ctx.securityKeys.delete(row.id);
      await ctx.audit.append({ action: 'security_key.remove', actor: auth.user.id, target: row.id });
      return reply.status(204).send();
    },
  );
}
