import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  HirzError,
  inviteAcceptedSchema,
  inviteAcceptSchema,
  invitePreviewSchema,
  inviteTokenSchema,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { startSession } from '../plugins/auth.ts';
import { tokenHash, type InviteRow } from '../repos/households.ts';
import { createUser } from './setup.ts';

const tokenParams = z.object({ token: z.string().max(64) });
const LIMIT = { max: 10, timeWindow: '1 minute' };

/** Public invite preview and acceptance (ADR 0019). Unknown, used and expired tokens look the same. */
export function inviteRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  /** A usable invite, or — for re-acceptance — one accepted by a user who never added a credential. */
  const resolve = async (token: string): Promise<{ inv: InviteRow; abandoned?: string }> => {
    if (!inviteTokenSchema.safeParse(token).success || !(await ctx.isSetupComplete()))
      throw new HirzError('not_found');
    const inv = await ctx.households.inviteByTokenHash(tokenHash(token));
    if (!inv || inv.expiresAt <= Date.now()) throw new HirzError('not_found');
    if (!inv.acceptedAt) return { inv };
    const by = inv.acceptedBy ? await ctx.users.byId(inv.acceptedBy) : undefined;
    if (by && !(await ctx.credentials.hasUsableCredential(by.id))) return { inv, abandoned: by.id };
    throw new HirzError('not_found');
  };

  r.get(
    '/api/v1/invites/:token',
    {
      config: { policy: 'public', rateLimit: LIMIT },
      schema: { tags: ['household'], params: tokenParams, response: { 200: invitePreviewSchema } },
    },
    async (req) => {
      const { inv } = await resolve(req.params.token);
      const hh = await ctx.households.byId(inv.householdId);
      const by = await ctx.users.byId(inv.createdBy);
      if (!hh) throw new HirzError('not_found');
      // An MSP operator who isn't in the workspace invites as the provider (ADR 0046).
      const brand = by && !(await ctx.households.membership(by.id)) ? await ctx.msp.branding() : null;
      return {
        householdName: hh.name,
        role: inv.role,
        invitedBy: brand?.name ?? by?.displayName ?? '',
        nameHint: inv.nameHint,
      };
    },
  );

  r.post(
    '/api/v1/invites/:token/accept',
    {
      config: { policy: 'public', rateLimit: LIMIT },
      schema: {
        tags: ['household'],
        params: tokenParams,
        body: inviteAcceptSchema,
        response: { 200: inviteAcceptedSchema },
      },
    },
    async (req, reply) => {
      const { inv, abandoned } = await resolve(req.params.token);
      const b = req.body;
      if (inv.role === 'dependent' && b.acknowledgeDependent !== true)
        throw new HirzError('validation', 'dependents must acknowledge what admins can see', [
          { path: 'acknowledgeDependent', message: 'required' },
        ]);
      const ipHash = await ctx.ipHash(req.ip);
      const existing = req.auth?.user;
      if (existing && existing.id !== abandoned) {
        // A signed-in user joins with their existing account.
        if (abandoned) throw new HirzError('not_found');
        if (await ctx.households.membership(existing.id)) throw new HirzError('already_in_household');
        await ctx.householdService.join(inv.householdId, existing.id, inv.role);
        await ctx.households.updateInvite(inv.id, {
          acceptedAt: Date.now(),
          acceptedBy: existing.id,
          emailEnc: null,
        });
        await ctx.audit.append({
          action: 'household.joined',
          actor: existing.id,
          target: inv.householdId,
          ipHash,
          meta: { role: inv.role },
        });
        return {
          userId: existing.id,
          householdId: inv.householdId,
          csrfToken: req.auth!.session.csrfToken,
          needsCredential: false,
        };
      }

      if (!b.displayName || !b.handle || !b.locale)
        throw new HirzError('validation', 'name, username and language are required', [
          ...(!b.displayName ? [{ path: 'displayName', message: 'required' }] : []),
          ...(!b.handle ? [{ path: 'handle', message: 'required' }] : []),
          ...(!b.locale ? [{ path: 'locale', message: 'required' }] : []),
        ]);
      if (abandoned) {
        // Same rule as the half-created admin (ADR 0007): replace the user who never finished.
        await ctx.users.delete(abandoned);
        await ctx.audit.append({ action: 'household.invitee_replaced', target: abandoned, ipHash });
      }
      if (await ctx.users.byHandle(b.handle))
        throw new HirzError('conflict', 'username taken', [{ path: 'handle', message: 'taken' }]);
      const id = await createUser(ctx, {
        handle: b.handle,
        displayName: b.displayName,
        locale: b.locale,
        timezone: b.timezone,
        role: 'user',
      });
      await ctx.householdService.join(inv.householdId, id, inv.role);
      await ctx.households.updateInvite(inv.id, { acceptedAt: Date.now(), acceptedBy: id, emailEnc: null });
      req.auth = null;
      const session = await startSession(ctx, req, reply, id);
      await ctx.audit.append({
        action: 'household.invite_accepted',
        actor: id,
        target: inv.householdId,
        ipHash,
        meta: { role: inv.role, invite: inv.id },
      });
      return {
        userId: id,
        householdId: inv.householdId,
        csrfToken: session.csrfToken,
        needsCredential: true,
      };
    },
  );
}
