import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  accountBulkCreateSchema,
  accountBulkResultSchema,
  accountCreateSchema,
  accountListSchema,
  accountSchema,
  accountUpdateSchema,
  carrierLockSchema,
  extensionDigestSchema,
  HirzError,
  spofReportSchema,
  type Account,
  type Recovery,
  blastRadiusSchema,
} from '@hirz/shared';
import { carrierLocked, EMPTY_RECOVERY } from '../accounts/service.ts';
import type { AppContext } from '../context.ts';
import { blastFor } from '../accounts/blast-service.ts';
import type { AuthState } from '../plugins/auth.ts';
import type { AccountRow } from '../repos/accounts.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });
const MAX_ACCOUNTS = 5000;

/** Account inventory (PLAN §2.3, §10, ADR 0013). Every query is scoped to the signed-in user. */
export function accountRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  /** Identity references must be the user's own, and phones/emails where a phone/email is meant. */
  const checkRefs = async (
    auth: AuthState,
    refs: { identityId?: string | null; twofaPhoneId?: string | null; recovery?: Recovery },
  ) => {
    const mine = new Map((await ctx.identities.forUser(auth.user.id)).map((i) => [i.id, i.type]));
    const want = (id: string | null | undefined, type?: string) => {
      if (id == null) return;
      const t = mine.get(id);
      if (!t || (type && t !== type)) throw new HirzError('validation');
    };
    want(refs.identityId);
    want(refs.twofaPhoneId, 'phone');
    want(refs.recovery?.phoneIdentityId, 'phone');
    want(refs.recovery?.emailIdentityId, 'email');
  };

  const owned = async (auth: AuthState, id: string) => {
    const row = await ctx.accounts.ownedBy(auth.user.id, id);
    if (!row) throw new HirzError('not_found');
    return row;
  };

  const one = async (auth: AuthState, id: string): Promise<Account> => {
    const a = (await ctx.accountService.list(auth.user)).accounts.find((x) => x.id === id);
    if (!a) throw new HirzError('not_found');
    return a;
  };

  r.get(
    '/api/v1/accounts',
    { config: { policy: 'user' }, schema: { tags: ['accounts'], response: { 200: accountListSchema } } },
    async (req) => ctx.accountService.list(req.auth!.user),
  );

  // Browser extension (ADR 0047): read with a `read` personal API token; matching happens in the browser.
  r.get(
    '/api/v1/extension/digest',
    {
      config: { policy: 'user', rateLimit: { max: 30, timeWindow: '1 hour' } },
      schema: { tags: ['accounts'], response: { 200: extensionDigestSchema } },
    },
    async (req) => ctx.accountService.extensionDigest(req.auth!.user),
  );

  r.post(
    '/api/v1/accounts',
    {
      config: { policy: 'user', rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: { tags: ['accounts'], body: accountCreateSchema, response: { 200: accountSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const b = req.body;
      if ((await ctx.accounts.forUser(auth.user.id)).length >= MAX_ACCOUNTS) throw new HirzError('conflict');
      await checkRefs(auth, b);
      const base = ctx.accountService.newRow(auth.user.id, b.domain);
      const row: AccountRow = {
        ...base,
        label: b.label ?? b.domain,
        identityId: b.identityId ?? null,
        ...(b.tier ? { tier: b.tier, tierSource: 'user' as const } : {}),
        twofaMethods: b.twofaMethods,
        smsFallback: b.smsFallback,
        twofaPhoneId: b.twofaPhoneId ?? null,
        recovery: b.recovery ?? EMPTY_RECOVERY,
        notesEnc: await ctx.accountService.sealPrivate(auth.user, base.id, {
          notes: b.notes ?? '',
          codesLocation: b.codesLocation ?? '',
        }),
        edited: true,
      };
      await ctx.accounts.insert([row]);
      await ctx.audit.append({ action: 'account.add', actor: auth.user.id, target: row.id });
      return one(auth, row.id);
    },
  );

  r.post(
    '/api/v1/accounts/bulk',
    {
      config: { policy: 'user', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['accounts'],
        body: accountBulkCreateSchema,
        response: { 200: accountBulkResultSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const b = req.body;
      await checkRefs(auth, { identityId: b.identityId ?? null });
      const existing = await ctx.accounts.forUser(auth.user.id);
      const have = new Set(existing.filter((a) => a.status !== 'deleted').map((a) => a.domain));
      const wanted = [...new Set(b.domains)].filter((d) => !have.has(d));
      if (existing.length + wanted.length > MAX_ACCOUNTS) throw new HirzError('conflict');
      // Domains only: no notes to seal; tiers are suggested as for a manual add.
      const rows: AccountRow[] = wanted.map((d) => ({
        ...ctx.accountService.newRow(auth.user.id, d),
        identityId: b.identityId ?? null,
        edited: true,
      }));
      if (rows.length) await ctx.accounts.insert(rows);
      await ctx.audit.append({
        action: 'account.bulk_add',
        actor: auth.user.id,
        meta: { count: rows.length },
      });
      return { added: rows.length, skipped: b.domains.length - rows.length };
    },
  );

  r.patch(
    '/api/v1/accounts/:id',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['accounts'],
        params: idParams,
        body: accountUpdateSchema,
        response: { 200: accountSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const row = await owned(auth, req.params.id);
      const b = req.body;
      await checkRefs(auth, b);
      const now = Date.now();
      const patch: Partial<AccountRow> = { edited: true, updatedAt: now };
      if (b.label !== undefined) patch.label = b.label;
      if (b.identityId !== undefined) patch.identityId = b.identityId;
      if (b.tier !== undefined)
        Object.assign(patch, b.tier === null ? { tierSource: 'auto' } : { tier: b.tier, tierSource: 'user' });
      if (b.twofaMethods !== undefined) patch.twofaMethods = b.twofaMethods;
      if (b.smsFallback !== undefined) patch.smsFallback = b.smsFallback;
      if (b.twofaPhoneId !== undefined) patch.twofaPhoneId = b.twofaPhoneId;
      if (b.recovery !== undefined) patch.recovery = b.recovery;
      if (b.status !== undefined) patch.status = b.status;
      if (b.reviewed) patch.lastReviewedAt = now;
      if (b.shared !== undefined && b.shared !== (row.householdId !== null)) {
        // Only into your own household (ADR 0019); unsharing is always allowed.
        const m = b.shared ? await ctx.householdService.require(auth.user.id) : undefined;
        patch.householdId = m ? m.household.id : null;
        await ctx.audit.append({
          action: b.shared ? 'account.shared' : 'account.unshared',
          actor: auth.user.id,
          target: row.id,
        });
      }
      if (b.notes !== undefined || b.codesLocation !== undefined) {
        const cur = await ctx.accountService.readPrivate(auth.user, row);
        patch.notesEnc = await ctx.accountService.sealPrivate(auth.user, row.id, {
          notes: b.notes ?? cur.notes,
          codesLocation: b.codesLocation ?? cur.codesLocation,
        });
      }
      await ctx.accounts.update(row.id, patch);
      await ctx.audit.append({ action: 'account.update', actor: auth.user.id, target: row.id });
      return one(auth, row.id);
    },
  );

  r.delete(
    '/api/v1/accounts/:id',
    { config: { policy: 'user' }, schema: { tags: ['accounts'], params: idParams } },
    async (req, reply) => {
      const auth = req.auth!;
      const row = await owned(auth, req.params.id);
      // An imported account would come back on the next sync: keep it as "deleted" instead.
      if (row.source === 'import')
        await ctx.accounts.update(row.id, { status: 'deleted', edited: true, updatedAt: Date.now() });
      else await ctx.accounts.delete([row.id]);
      await ctx.audit.append({ action: 'account.remove', actor: auth.user.id, target: row.id });
      return reply.status(204).send();
    },
  );

  r.get(
    '/api/v1/accounts/blast-radius',
    { config: { policy: 'user' }, schema: { tags: ['accounts'], response: { 200: blastRadiusSchema } } },
    async (req) => blastFor(ctx, req.auth!.user),
  );

  r.get(
    '/api/v1/accounts/sms-spof',
    { config: { policy: 'user' }, schema: { tags: ['accounts'], response: { 200: spofReportSchema } } },
    async (req) => ctx.accountService.spof(req.auth!.user),
  );

  r.put(
    '/api/v1/accounts/sms-spof/carrier-lock',
    {
      config: { policy: 'user' },
      schema: { tags: ['accounts'], body: carrierLockSchema, response: { 200: spofReportSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const { phoneIdentityId, locked } = req.body;
      await checkRefs(auth, { twofaPhoneId: phoneIdentityId });
      const set = carrierLocked(auth.user);
      if (locked) set.add(phoneIdentityId);
      else set.delete(phoneIdentityId);
      const settingsJson = { ...auth.user.settingsJson, carrierLocked: [...set] };
      await ctx.users.update(auth.user.id, { settingsJson });
      return ctx.accountService.spof({ ...auth.user, settingsJson });
    },
  );

  r.post(
    '/api/v1/admin/datasets/sync',
    {
      config: { policy: 'admin', rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: { tags: ['admin'] },
    },
    async (req, reply) => {
      if ((await ctx.datasetSync.enabledSources()).length === 0) throw new HirzError('provider_disabled');
      await ctx.datasetSync.requestSync();
      await ctx.audit.append({ action: 'datasets.sync_requested', actor: req.auth!.user.id });
      void ctx.worker.drain();
      return reply.status(202).send({ queued: true });
    },
  );
}
