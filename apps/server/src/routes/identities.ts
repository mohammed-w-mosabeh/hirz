import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { blindIndex } from '@hirz/crypto';
import { newId } from '@hirz/db';
import {
  BREACH_STATUSES,
  breachListSchema,
  breachStatusUpdateSchema,
  HirzError,
  identityCreateSchema,
  identityListSchema,
  identitySchema,
  identityUpdateSchema,
  infostealerHitListSchema,
  normalizeEmail,
  normalizePhone,
  type Identity,
  type UserBreach,
  compartmentsSchema,
} from '@hirz/shared';
import { compartments } from '../accounts/compartments.ts';
import { listHits } from '../breaches/hits.ts';
import { planFor } from '../breaches/playbooks.ts';
import { META_CATALOG_SYNCED } from '../breaches/service.ts';
import type { AppContext } from '../context.ts';
import type { AuthState } from '../plugins/auth.ts';
import { identityAad, IdentityExistsError, type IdentityRow } from '../repos/identities.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });

/** Identities & breaches (PLAN §2.2, §10). Every query is scoped to the signed-in user. */
export function identityRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  const toApi = async (auth: AuthState, row: IdentityRow, open: number): Promise<Identity> => ({
    id: row.id,
    type: row.type,
    value: await ctx.decryptFor(auth.user, row.valueEnc, identityAad(row.id)),
    label: row.label,
    monitor: row.monitor,
    lastCheckedAt: row.lastCheckedAt,
    lastCheckProvider: row.lastCheckProvider,
    lastCheckError: row.lastCheckError,
    stealerCheckedAt: row.stealerCheckedAt,
    stealerCheckProvider: row.stealerCheckProvider,
    stealerCheckError: row.stealerCheckError,
    createdAt: row.createdAt,
    openBreaches: open,
  });

  const owned = async (auth: AuthState, id: string) => {
    const row = await ctx.identities.ownedBy(auth.user.id, id);
    if (!row) throw new HirzError('not_found');
    return row;
  };

  const kick = () => void ctx.worker.drain();

  r.get(
    '/api/v1/identities/compartments',
    { config: { policy: 'user' }, schema: { tags: ['identities'], response: { 200: compartmentsSchema } } },
    async (req) => {
      const user = req.auth!.user;
      const { accounts } = await ctx.accountService.list(user, { withPrivate: false });
      const emails = (await ctx.identities.forUser(user.id)).filter((i) => i.type === 'email');
      return compartments(accounts, emails);
    },
  );

  r.get(
    '/api/v1/identities',
    { config: { policy: 'user' }, schema: { tags: ['identities'], response: { 200: identityListSchema } } },
    async (req) => {
      const auth = req.auth!;
      const rows = await ctx.identities.forUser(auth.user.id);
      const counts = await ctx.identities.openCounts(rows.map((x) => x.id));
      return {
        identities: await Promise.all(rows.map((x) => toApi(auth, x, counts.get(x.id) ?? 0))),
        checkProvider: await ctx.breachService.checkProvider(),
        stealerCheck: await ctx.infostealer.anyEnabled(),
      };
    },
  );

  r.post(
    '/api/v1/identities',
    {
      config: { policy: 'user', rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: { tags: ['identities'], body: identityCreateSchema, response: { 200: identitySchema } },
    },
    async (req) => {
      const auth = req.auth!;
      if ((await ctx.identities.forUser(auth.user.id)).length >= 50) throw new HirzError('conflict');
      const { type } = req.body;
      const value =
        type === 'email'
          ? normalizeEmail(req.body.value)
          : type === 'phone'
            ? normalizePhone(req.body.value)
            : req.body.value.toLowerCase();
      const monitor = type === 'email' && req.body.monitor;
      const id = newId('idn');
      const row: IdentityRow = {
        id,
        userId: auth.user.id,
        type,
        valueEnc: await ctx.encryptFor(auth.user, value, identityAad(id)),
        // Per-user scope: the same email for two users must not be linkable across them.
        valueBidx: await blindIndex(ctx.keys.bidx, `identity.${type}:${auth.user.id}`, value),
        label: req.body.label || null,
        storage: 'server',
        monitor,
        lastCheckedAt: null,
        lastCheckProvider: null,
        lastCheckError: null,
        stealerCheckedAt: null,
        stealerCheckProvider: null,
        stealerCheckError: null,
        verifiedAt: null,
        createdAt: Date.now(),
      };
      try {
        await ctx.identities.insert(row);
      } catch (e) {
        if (e instanceof IdentityExistsError) throw new HirzError('conflict');
        throw e;
      }
      await ctx.audit.append({ action: 'identity.add', actor: auth.user.id, target: id });
      if (row.monitor && (await ctx.breachService.checkProvider())) await ctx.breachService.requestCheck(id);
      if (row.monitor) await ctx.infostealer.requestCheck(id);
      kick();
      return toApi(auth, row, 0);
    },
  );

  r.patch(
    '/api/v1/identities/:id',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['identities'],
        params: idParams,
        body: identityUpdateSchema,
        response: { 200: identitySchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const row = await owned(auth, req.params.id);
      const patch = {
        ...(req.body.label !== undefined ? { label: req.body.label || null } : {}),
        ...(req.body.monitor !== undefined ? { monitor: row.type === 'email' && req.body.monitor } : {}),
      };
      await ctx.identities.update(row.id, patch);
      const counts = await ctx.identities.openCounts([row.id]);
      return toApi(auth, { ...row, ...patch }, counts.get(row.id) ?? 0);
    },
  );

  r.delete(
    '/api/v1/identities/:id',
    { config: { policy: 'user' }, schema: { tags: ['identities'], params: idParams } },
    async (req, reply) => {
      const auth = req.auth!;
      const row = await owned(auth, req.params.id);
      await ctx.identities.delete(row.id);
      await ctx.audit.append({ action: 'identity.remove', actor: auth.user.id, target: row.id });
      return reply.status(204).send();
    },
  );

  r.post(
    '/api/v1/identities/:id/check',
    {
      config: { policy: 'user', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['identities'],
        params: idParams,
        response: { 202: z.object({ queued: z.boolean() }) },
      },
    },
    async (req, reply) => {
      const auth = req.auth!;
      const row = await owned(auth, req.params.id);
      if (row.type !== 'email') throw new HirzError('validation');
      const breach = !!(await ctx.breachService.checkProvider());
      const stealer = await ctx.infostealer.anyEnabled();
      if (!breach && !stealer) throw new HirzError('provider_disabled');
      const queued =
        (breach && (await ctx.breachService.requestCheck(row.id))) ||
        (stealer && (await ctx.infostealer.requestCheck(row.id)));
      kick();
      return reply.status(202).send({ queued });
    },
  );

  r.get(
    '/api/v1/breaches',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['breaches'],
        querystring: z.object({ status: z.enum(BREACH_STATUSES).optional() }),
        response: { 200: breachListSchema },
      },
    },
    async (req) => {
      const rows = await ctx.identities.breachesForUser(req.auth!.user.id, req.query.status);
      const synced = await ctx.meta.get(META_CATALOG_SYNCED);
      return {
        breaches: rows.map(({ link, breach }): UserBreach => ({
          id: link.id,
          identityId: link.identityId,
          status: link.status,
          firstSeen: link.firstSeen,
          resolvedAt: link.resolvedAt,
          history: link.history,
          provider: link.provider,
          breach: {
            name: breach.name,
            title: breach.title,
            domain: breach.domain,
            breachDate: breach.breachDate,
            addedDate: breach.addedDate,
            pwnCount: breach.pwnCount,
            dataClasses: breach.dataClasses,
            flags: breach.flags,
            description: breach.description,
            detailed: breach.dataClasses.length > 0,
          },
          playbooks: planFor(ctx.playbooks, breach).map((p) => ({
            key: p.key,
            effortMinutes: p.effortMinutes,
            steps: p.steps,
          })),
        })),
        catalogSyncedAt: synced ? Number(synced) : null,
      };
    },
  );

  r.patch(
    '/api/v1/identity-breaches/:id',
    {
      config: { policy: 'user' },
      schema: { tags: ['breaches'], params: idParams, body: breachStatusUpdateSchema },
    },
    async (req, reply) => {
      const auth = req.auth!;
      const link = await ctx.identities.linkOwnedBy(auth.user.id, req.params.id);
      if (!link) throw new HirzError('not_found');
      await ctx.identities.setLinkStatus(link, req.body.status);
      await ctx.audit.append({
        action: 'breach.status',
        actor: auth.user.id,
        target: link.id,
        meta: { status: req.body.status },
      });
      return reply.status(204).send();
    },
  );

  // ---- Infostealer hits (ADR 0023) ----

  r.get(
    '/api/v1/infostealer-hits',
    {
      config: { policy: 'user' },
      schema: { tags: ['breaches'], response: { 200: infostealerHitListSchema } },
    },
    async (req) => ({ hits: await listHits(ctx, req.auth!.user) }),
  );

  r.patch(
    '/api/v1/infostealer-hits/:id',
    {
      config: { policy: 'user' },
      schema: { tags: ['breaches'], params: idParams, body: breachStatusUpdateSchema },
    },
    async (req, reply) => {
      const auth = req.auth!;
      const row = await ctx.infostealerHits.ownedBy(auth.user.id, req.params.id);
      if (!row) throw new HirzError('not_found');
      await ctx.infostealerHits.setStatus(row, req.body.status);
      await ctx.audit.append({
        action: 'infostealer.status',
        actor: auth.user.id,
        target: row.id,
        meta: { status: req.body.status },
      });
      return reply.status(204).send();
    },
  );
}
