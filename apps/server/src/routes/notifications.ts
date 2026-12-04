import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { newId } from '@hirz/db';
import {
  channelCreateSchema,
  channelListSchema,
  channelSchema,
  channelUpdateSchema,
  HirzError,
  testResultSchema,
  DEFAULT_ROUTES,
  WEB_PUSH_HOSTS,
  webPushKeySchema,
  type Channel,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import type { AuthState } from '../plugins/auth.ts';
import { targetOf } from '../notify/messages.ts';
import type { ChannelRow } from '../repos/notifications.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });
const MAX_CHANNELS = 20;

/** Notification channels (PLAN §2.11, §10, ADR 0016). Secrets are write-only. */
export function notificationRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const N = ctx.notify;

  const toApi = async (auth: AuthState, row: ChannelRow): Promise<Channel> => {
    const config = await N.open(auth.user, row);
    return {
      id: row.id,
      type: row.type,
      name: row.name,
      enabled: row.enabled,
      minSeverity: row.minSeverity,
      detail: row.detail,
      target: targetOf(config),
      hasSecret:
        config.type === 'telegram' ||
        config.type === 'discord' ||
        config.type === 'slack' ||
        config.type === 'webpush' ||
        ('token' in config && !!config.token) ||
        ('secret' in config && !!config.secret),
      quietHours: row.quietHours ?? null,
      routes: (row.routes as Channel['routes'] | null) ?? [...DEFAULT_ROUTES],
      lastSentAt: row.lastSentAt,
      lastError: row.lastError,
      createdAt: row.createdAt,
    };
  };
  const owned = async (auth: AuthState, id: string) => {
    const row = await ctx.notifications.ownedBy(auth.user.id, id);
    if (!row) throw new HirzError('not_found');
    return row;
  };

  r.get(
    '/api/v1/notifications/channels',
    { config: { policy: 'user' }, schema: { tags: ['notifications'], response: { 200: channelListSchema } } },
    async (req) => {
      const auth = req.auth!;
      const rows = await ctx.notifications.forUser(auth.user.id);
      return { channels: await Promise.all(rows.map((x) => toApi(auth, x))), available: await N.available() };
    },
  );

  r.get(
    '/api/v1/notifications/webpush-key',
    { config: { policy: 'user' }, schema: { tags: ['notifications'], response: { 200: webPushKeySchema } } },
    async () => {
      if (!(await N.available()).includes('webpush')) throw new HirzError('provider_disabled');
      return { publicKey: await N.webPushKey() };
    },
  );

  r.post(
    '/api/v1/notifications/channels',
    {
      config: { policy: 'user', rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags: ['notifications'], body: channelCreateSchema, response: { 200: channelSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const b = req.body;
      if (!(await N.available()).includes(b.config.type)) throw new HirzError('provider_disabled');
      // Only the push services the `webpush` provider allows (ADR 0048); egress would refuse others anyway.
      if (
        b.config.type === 'webpush' &&
        !(WEB_PUSH_HOSTS as readonly string[]).includes(new URL(b.config.endpoint).hostname)
      )
        throw new HirzError('validation', 'unsupported push service', [
          { path: 'config.endpoint', message: 'push_service_unsupported' },
        ]);
      if ((await ctx.notifications.forUser(auth.user.id)).length >= MAX_CHANNELS)
        throw new HirzError('conflict');
      const id = newId('nch');
      const row: ChannelRow = {
        id,
        ownerType: 'user',
        ownerId: auth.user.id,
        type: b.config.type,
        name: b.name,
        configEnc: await N.seal(auth.user, id, b.config),
        minSeverity: b.minSeverity,
        detail: b.detail,
        quietHours: b.quietHours ?? null,
        routes: b.routes ?? null,
        enabled: true,
        lastSentAt: null,
        lastError: null,
        createdAt: Date.now(),
      };
      await ctx.notifications.insert(row);
      await ctx.audit.append({
        action: 'notification.channel_add',
        actor: auth.user.id,
        target: id,
        meta: { type: row.type },
      });
      return toApi(auth, row);
    },
  );

  r.patch(
    '/api/v1/notifications/channels/:id',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['notifications'],
        params: idParams,
        body: channelUpdateSchema,
        response: { 200: channelSchema },
      },
    },
    async (req) => {
      const auth = req.auth!;
      const row = await owned(auth, req.params.id);
      const patch = Object.fromEntries(
        Object.entries(req.body).filter(([, v]) => v !== undefined),
      ) as Partial<ChannelRow>;
      await ctx.notifications.update(row.id, patch);
      return toApi(auth, { ...row, ...patch });
    },
  );

  r.delete(
    '/api/v1/notifications/channels/:id',
    { config: { policy: 'user' }, schema: { tags: ['notifications'], params: idParams } },
    async (req, reply) => {
      const auth = req.auth!;
      const row = await owned(auth, req.params.id);
      await ctx.notifications.delete(row.id);
      await ctx.audit.append({ action: 'notification.channel_remove', actor: auth.user.id, target: row.id });
      return reply.status(204).send();
    },
  );

  r.post(
    '/api/v1/notifications/channels/:id/test',
    {
      config: { policy: 'user', rateLimit: { max: 6, timeWindow: '1 minute' } },
      schema: { tags: ['notifications'], params: idParams, response: { 200: testResultSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      return N.test(auth.user, await owned(auth, req.params.id));
    },
  );
}
