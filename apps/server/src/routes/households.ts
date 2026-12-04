import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { resources } from '@hirz/i18n';
import { newId } from '@hirz/db';
import {
  boxKeySchema,
  HirzError,
  hrkWrapSchema,
  householdCreateSchema,
  householdStateSchema,
  householdUpdateSchema,
  INVITE_TTL_MS,
  inviteCreatedSchema,
  inviteCreateSchema,
  memberSummarySchema,
  memberUpdateSchema,
  householdMspShareSchema,
  shareDetailsSchema,
  type HouseholdState,
  type Locale,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { assertRecentReauth, type AuthState } from '../plugins/auth.ts';
import { HouseholdService } from '../households/service.ts';
import { inviteEmailAad, tokenHash, type InviteRow } from '../repos/households.ts';
import { inviteRoutes } from './invites.ts';
import { householdAccountRoutes } from './household-accounts.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });
const MAX_PENDING_INVITES = 20;

/** Household (family) mode, ADR 0019. Household membership and role are checked in every handler. */
export function householdRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const H = ctx.householdService;

  const state = async (auth: AuthState): Promise<HouseholdState> => {
    const m = await H.membershipOf(auth.user.id);
    return {
      household: m ? await H.view(m) : null,
      canCreate: !m && auth.user.role === 'admin',
    };
  };
  const audit = (auth: AuthState, action: string, target?: string, meta?: Record<string, unknown>) =>
    ctx.audit.append({ action, actor: auth.user.id, target, ipHash: auth.session.ipHash, meta });

  r.get(
    '/api/v1/household',
    { config: { policy: 'user' }, schema: { tags: ['household'], response: { 200: householdStateSchema } } },
    async (req) => state(req.auth!),
  );

  r.post(
    '/api/v1/household',
    {
      config: { policy: 'admin' },
      schema: { tags: ['household'], body: householdCreateSchema, response: { 200: householdStateSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const hh = await H.create(auth.user, req.body.name);
      await audit(auth, 'household.created', hh.id);
      return state(auth);
    },
  );

  r.patch(
    '/api/v1/household',
    {
      config: { policy: 'user' },
      schema: { tags: ['household'], body: householdUpdateSchema, response: { 200: householdStateSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      await ctx.households.update(m.household.id, { name: req.body.name });
      await audit(auth, 'household.renamed', m.household.id);
      return state(auth);
    },
  );

  r.delete(
    '/api/v1/household',
    { config: { policy: 'user', reauth: true }, schema: { tags: ['household'] } },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      if ((await ctx.households.members(m.household.id)).length > 1)
        throw new HirzError('conflict', 'remove the other members first');
      await ctx.households.delete(m.household.id);
      await audit(auth, 'household.deleted', m.household.id);
      return { ok: true };
    },
  );

  r.post(
    '/api/v1/household/invites',
    {
      config: { policy: 'user', reauth: true, rateLimit: { max: 20, timeWindow: '1 hour' } },
      schema: { tags: ['household'], body: inviteCreateSchema, response: { 200: inviteCreatedSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      const now = Date.now();
      if ((await ctx.households.pendingInvites(m.household.id, now)).length >= MAX_PENDING_INVITES)
        throw new HirzError('conflict', 'too many pending invites');
      const token = randomBytes(32).toString('base64url');
      const row: InviteRow = {
        id: newId('inv'),
        householdId: m.household.id,
        tokenHash: tokenHash(token),
        role: req.body.role,
        nameHint: req.body.nameHint ?? null,
        emailEnc: null,
        createdBy: auth.user.id,
        expiresAt: now + INVITE_TTL_MS,
        acceptedAt: null,
        acceptedBy: null,
        createdAt: now,
      };
      await ctx.households.insertInvite(row);
      const url = new URL(`/join/${token}`, ctx.config.publicUrl).toString();
      let emailed = false;
      if (req.body.email) {
        const locale = (auth.user.locale in resources ? auth.user.locale : 'en') as Locale;
        const t = resources[locale].translation.family.inviteEmail as { subject: string; body: string };
        const vars: Record<string, string> = { household: m.household.name, inviter: auth.user.displayName };
        const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
        try {
          await ctx.notify.sendEmail(req.body.email, fill(t.subject), `${fill(t.body)}\n\n${url}\n`);
          emailed = true;
          row.emailEnc = await ctx.encryptFor(auth.user, req.body.email, inviteEmailAad(row.id));
          await ctx.households.updateInvite(row.id, { emailEnc: row.emailEnc });
        } catch {
          // The link is still shown; the UI says the email wasn't sent.
        }
      }
      await audit(auth, 'household.invite_created', row.id, { role: row.role, emailed });
      return { invite: HouseholdService.toInvite(row), url, token };
    },
  );

  r.delete(
    '/api/v1/household/invites/:id',
    { config: { policy: 'user' }, schema: { tags: ['household'], params: idParams } },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      const inv = await ctx.households.invite(req.params.id);
      if (!inv || inv.householdId !== m.household.id || inv.acceptedAt) throw new HirzError('not_found');
      await ctx.households.deleteInvite(inv.id);
      await audit(auth, 'household.invite_revoked', inv.id);
      return { ok: true };
    },
  );

  r.patch(
    '/api/v1/household/members/:id',
    {
      config: { policy: 'user', reauth: true },
      schema: {
        tags: ['household'],
        params: idParams,
        body: memberUpdateSchema,
        response: { 200: householdStateSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      const target = await H.memberOf(m, req.params.id);
      if (target.role === 'admin' && req.body.role !== 'admin')
        await H.assertKeepsAdmin(m.household.id, target.userId);
      await ctx.households.updateMember(target.userId, { role: req.body.role });
      await audit(auth, 'household.role_changed', target.userId, { from: target.role, to: req.body.role });
      return state(auth);
    },
  );

  /** Remove a member (household admin) or leave (yourself). */
  r.delete(
    '/api/v1/household/members/:id',
    { config: { policy: 'user', reauth: true }, schema: { tags: ['household'], params: idParams } },
    async (req) => {
      const auth = req.auth!;
      const self = req.params.id === auth.user.id;
      const m = await H.require(auth.user.id, { admin: !self });
      const target = await H.memberOf(m, req.params.id);
      await H.leave(m, target.userId);
      await audit(auth, self ? 'household.left' : 'household.member_removed', target.userId);
      return { ok: true };
    },
  );

  r.get(
    '/api/v1/household/members/:id/summary',
    {
      config: { policy: 'user' },
      schema: { tags: ['household'], params: idParams, response: { 200: memberSummarySchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      const target = await H.memberOf(m, req.params.id);
      const summary = await H.summary(m, target);
      await audit(auth, 'household.summary_viewed', target.userId, { detailed: summary.detailed });
      return summary;
    },
  );

  r.put(
    '/api/v1/household/me/share',
    {
      config: { policy: 'user' },
      schema: { tags: ['household'], body: shareDetailsSchema, response: { 200: householdStateSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id);
      await ctx.households.updateMember(auth.user.id, { shareDetails: req.body.shareDetails });
      if (m.me.shareDetails !== req.body.shareDetails)
        await audit(auth, 'household.share_details_changed', auth.user.id, {
          shareDetails: req.body.shareDetails,
        });
      return state(auth);
    },
  );

  // MSP overview consent (ADR 0046): household admins only, visible to every member, audited.
  r.put(
    '/api/v1/household/msp-share',
    {
      config: { policy: 'user' },
      schema: { tags: ['household'], body: householdMspShareSchema, response: { 200: householdStateSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      if (!(await ctx.msp.enabled())) throw new HirzError('not_found');
      const { share } = req.body;
      if (share === !!m.household.mspSharedAt) return state(auth);
      // Starting to share data is a consent decision: ask for a fresh sign-in.
      if (share) assertRecentReauth(auth);
      await ctx.households.update(m.household.id, {
        mspSharedAt: share ? Date.now() : null,
        mspSharedBy: share ? auth.user.id : null,
      });
      await audit(auth, share ? 'household.msp_share_on' : 'household.msp_share_off', m.household.id);
      return state(auth);
    },
  );

  // ---- HRK distribution (ADR 0019): opaque client-made values, membership and role checked here. ----

  r.put(
    '/api/v1/household/me/box-key',
    {
      config: { policy: 'user', cli: true },
      schema: { tags: ['household'], body: boxKeySchema, response: { 200: householdStateSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id);
      if (m.me.boxPublicKey !== req.body.publicKey) {
        await H.setBoxKey(m, req.body.publicKey);
        await audit(auth, 'household.box_key_set', auth.user.id, { replaced: !!m.me.boxPublicKey });
      }
      return state(auth);
    },
  );

  r.put(
    '/api/v1/household/members/:id/hrk',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['household'],
        params: idParams,
        body: hrkWrapSchema,
        response: { 200: householdStateSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      const target = await H.memberOf(m, req.params.id);
      await H.setHrk(m, target, req.body.sealed, req.body.forKey);
      await audit(auth, 'household.hrk_shared', target.userId);
      return state(auth);
    },
  );

  r.post(
    '/api/v1/household/hrk/rotate',
    {
      config: { policy: 'user', reauth: true },
      schema: { tags: ['household'], response: { 200: householdStateSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const m = await H.require(auth.user.id, { admin: true });
      await H.rotateHrk(m);
      await audit(auth, 'household.hrk_rotated', m.household.id);
      return state(auth);
    },
  );

  inviteRoutes(app, ctx);
  householdAccountRoutes(app, ctx);
}
