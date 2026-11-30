import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  HirzError,
  sharedAccountCreateSchema,
  sharedAccountListSchema,
  sharedAccountSchema,
  sharedAccountUpdateSchema,
  type SharedAccount,
} from '@hirz/shared';
import { EMPTY_RECOVERY } from '../accounts/service.ts';
import type { AppContext } from '../context.ts';
import type { AuthState } from '../plugins/auth.ts';
import type { AccountRow } from '../repos/accounts.ts';
import type { Membership } from '../households/service.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });
const MAX_SHARED = 200;

/**
 * Shared household accounts (ADR 0019): router, ISP, streaming, utilities. Each is an ordinary account
 * of its owner with `household_id` set; other members get a read-only view without notes or identities.
 */
export function householdAccountRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const H = ctx.householdService;

  const list = async (m: Membership): Promise<SharedAccount[]> => {
    const rows = await ctx.accounts.sharedIn(m.household.id);
    const out: SharedAccount[] = [];
    for (const ownerId of new Set(rows.map((x) => x.userId))) {
      const owner = await ctx.users.byId(ownerId);
      if (!owner) continue;
      const mine = new Set(rows.filter((x) => x.userId === ownerId).map((x) => x.id));
      const { accounts } = await ctx.accountService.list(owner, { withPrivate: false });
      for (const a of accounts.filter((x) => mine.has(x.id)))
        out.push({
          id: a.id,
          domain: a.domain,
          label: a.label,
          tier: a.tier,
          status: a.status,
          ownerId,
          ownerName: owner.displayName,
          effectiveMethods: a.effectiveMethods,
          reassignable: a.source === 'manual',
        });
    }
    return out.sort((a, b) => a.domain.localeCompare(b.domain) || a.label.localeCompare(b.label));
  };
  const sharedRow = async (m: Membership, id: string): Promise<AccountRow> => {
    const row = (await ctx.accounts.sharedIn(m.household.id)).find((x) => x.id === id);
    if (!row) throw new HirzError('not_found');
    return row;
  };
  const one = async (m: Membership, id: string) => {
    const a = (await list(m)).find((x) => x.id === id);
    if (!a) throw new HirzError('not_found');
    return a;
  };
  const audit = (auth: AuthState, action: string, target: string, meta?: Record<string, unknown>) =>
    ctx.audit.append({ action, actor: auth.user.id, target, ipHash: auth.session.ipHash, meta });

  r.get(
    '/api/v1/household/accounts',
    {
      config: { policy: 'user' },
      schema: { tags: ['household'], response: { 200: sharedAccountListSchema } },
    },
    async (req) => ({ accounts: await list(await H.require(req.auth!.user.id)) }),
  );

  r.post(
    '/api/v1/household/accounts',
    {
      config: { policy: 'user', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['household'],
        body: sharedAccountCreateSchema,
        response: { 200: sharedAccountSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      const owner = await H.memberOf(m, req.body.ownerId);
      if ((await ctx.accounts.sharedIn(m.household.id)).length >= MAX_SHARED) throw new HirzError('conflict');
      const b = req.body;
      const row: AccountRow = {
        ...ctx.accountService.newRow(owner.userId, b.domain),
        householdId: m.household.id,
        label: b.label ?? b.domain,
        ...(b.tier ? { tier: b.tier, tierSource: 'user' as const } : {}),
        twofaMethods: b.twofaMethods,
        edited: true,
      };
      await ctx.accounts.insert([row]);
      await audit(auth, 'household.account_added', row.id, { owner: owner.userId });
      return one(m, row.id);
    },
  );

  /** Reassign the owner. Owner-specific links (identities, recovery) don't carry over; notes move. */
  r.patch(
    '/api/v1/household/accounts/:id',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['household'],
        params: idParams,
        body: sharedAccountUpdateSchema,
        response: { 200: sharedAccountSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      const row = await sharedRow(m, req.params.id);
      const to = await H.memberOf(m, req.body.ownerId);
      if (to.userId === row.userId) return one(m, row.id);
      if (row.source !== 'manual') throw new HirzError('conflict', 'imported accounts stay with their vault');
      const [from, next] = [await ctx.users.byId(row.userId), await ctx.users.byId(to.userId)];
      if (!from || !next) throw new HirzError('not_found');
      const notes = await ctx.accountService.readPrivate(from, row);
      await ctx.accounts.reassign(row.id, to.userId, {
        identityId: null,
        twofaPhoneId: null,
        recovery: EMPTY_RECOVERY,
        notesEnc: await ctx.accountService.sealPrivate(next, row.id, notes),
        updatedAt: Date.now(),
      });
      await audit(auth, 'household.account_reassigned', row.id, { from: row.userId, to: to.userId });
      return one(m, row.id);
    },
  );

  /** Stop sharing (household admin or the owner): it stays the owner's personal account. */
  r.delete(
    '/api/v1/household/accounts/:id',
    { config: { policy: 'user' }, schema: { tags: ['household'], params: idParams } },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id);
      const row = await sharedRow(m, req.params.id);
      if (m.me.role !== 'admin' && row.userId !== auth.user.id) throw new HirzError('forbidden');
      await ctx.accounts.update(row.id, { householdId: null, updatedAt: Date.now() });
      await audit(auth, 'household.account_unshared', row.id);
      return { ok: true };
    },
  );
}
