import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  brandingStateSchema,
  mspLogoSchema,
  mspSettingsSchema,
  mspUpdateSchema,
  workspaceCreateSchema,
  workspaceInvitedSchema,
  workspaceInviteSchema,
  workspaceListSchema,
  workspaceReportSchema,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import type { AuthState } from '../plugins/auth.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });

/** Pro / MSP mode (ADR 0046): branding for everyone, workspaces for instance admins. */
export function mspRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const M = ctx.msp;
  const audit = (auth: AuthState, action: string, target?: string, meta?: Record<string, unknown>) =>
    ctx.audit.append({ action, actor: auth.user.id, target, ipHash: auth.session.ipHash, meta });
  const joinUrl = (token: string) => new URL(`/join/${token}`, ctx.config.publicUrl).toString();

  r.get(
    '/api/v1/branding',
    { config: { policy: 'user' }, schema: { tags: ['msp'], response: { 200: brandingStateSchema } } },
    async () => ({ branding: await M.branding() }),
  );

  r.get(
    '/api/v1/admin/msp',
    { config: { policy: 'admin' }, schema: { tags: ['admin', 'msp'], response: { 200: mspSettingsSchema } } },
    async () => M.settings(),
  );

  r.patch(
    '/api/v1/admin/msp',
    {
      config: { policy: 'admin' },
      schema: { tags: ['admin', 'msp'], body: mspUpdateSchema, response: { 200: mspSettingsSchema } },
    },
    async (req) => {
      const before = await M.enabled();
      const out = await M.update(req.body);
      await audit(req.auth!, 'msp.updated', undefined, {
        fields: Object.keys(req.body),
        ...(before !== out.enabled ? { enabled: out.enabled } : {}),
      });
      return out;
    },
  );

  r.put(
    '/api/v1/admin/msp/logo',
    {
      config: { policy: 'admin' },
      bodyLimit: 128 * 1024,
      schema: { tags: ['admin', 'msp'], body: mspLogoSchema, response: { 200: mspSettingsSchema } },
    },
    async (req) => {
      const out = await M.setLogo(req.body.type, req.body.data);
      await audit(req.auth!, 'msp.logo_set', undefined, { type: req.body.type });
      return out;
    },
  );

  r.delete(
    '/api/v1/admin/msp/logo',
    { config: { policy: 'admin' }, schema: { tags: ['admin', 'msp'], response: { 200: mspSettingsSchema } } },
    async (req) => {
      const out = await M.clearLogo();
      await audit(req.auth!, 'msp.logo_removed');
      return out;
    },
  );

  r.get(
    '/api/v1/admin/workspaces',
    {
      config: { policy: 'admin' },
      schema: { tags: ['admin', 'msp'], response: { 200: workspaceListSchema } },
    },
    async () => {
      await M.requireEnabled();
      return { workspaces: await M.list() };
    },
  );

  r.post(
    '/api/v1/admin/workspaces',
    {
      config: { policy: 'admin', reauth: true, rateLimit: { max: 30, timeWindow: '1 hour' } },
      schema: {
        tags: ['admin', 'msp'],
        body: workspaceCreateSchema,
        response: { 200: workspaceInvitedSchema },
      },
    },
    async (req) => {
      await M.requireEnabled();
      const auth = req.auth!;
      const { row, invite, token } = await M.create(auth.user, req.body.name, req.body.adminNameHint);
      await audit(auth, 'msp.workspace_created', row.id, { invite: invite.id });
      return { workspace: await M.workspace(row), url: joinUrl(token), token };
    },
  );

  r.post(
    '/api/v1/admin/workspaces/:id/invite',
    {
      config: { policy: 'admin', reauth: true, rateLimit: { max: 30, timeWindow: '1 hour' } },
      schema: {
        tags: ['admin', 'msp'],
        params: idParams,
        body: workspaceInviteSchema,
        response: { 200: workspaceInvitedSchema },
      },
    },
    async (req) => {
      await M.requireEnabled();
      const auth = req.auth!;
      const hh = await M.byId(req.params.id);
      const { invite, token } = await M.invite(auth.user, hh, req.body.adminNameHint);
      await audit(auth, 'msp.workspace_invite', hh.id, { invite: invite.id });
      return { workspace: await M.workspace(hh), url: joinUrl(token), token };
    },
  );

  r.delete(
    '/api/v1/admin/workspaces/:id',
    {
      config: { policy: 'admin', reauth: true },
      schema: { tags: ['admin', 'msp'], params: idParams },
    },
    async (req) => {
      await M.requireEnabled();
      const hh = await M.byId(req.params.id);
      await M.remove(hh);
      await audit(req.auth!, 'msp.workspace_deleted', hh.id);
      return { ok: true };
    },
  );

  r.get(
    '/api/v1/admin/workspaces/:id/report',
    {
      config: { policy: 'admin' },
      schema: { tags: ['admin', 'msp'], params: idParams, response: { 200: workspaceReportSchema } },
    },
    async (req) => {
      await M.requireEnabled();
      const hh = await M.byId(req.params.id);
      const overview = await M.overview(hh);
      await audit(req.auth!, 'msp.overview_viewed', hh.id);
      return { workspace: await M.workspace(hh), overview, generatedAt: Date.now() };
    },
  );
}
