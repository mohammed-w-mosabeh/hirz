import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  assistChecklistUpdateSchema,
  assistListSchema,
  assistTaskUpdateSchema,
  assistViewSchema,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import {
  acceptAssist,
  assistChecklist,
  assistTask,
  assistView,
  endAssist,
  listAssist,
  requestAssist,
} from '../households/assist.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });
const tags = ['household'];

/** Household assist sessions (ADR 0041). Browser sessions only: no `cli` flag, denied to API tokens. */
export function assistRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const list = async (userId: string) => ({ sessions: await listAssist(ctx, userId) });

  r.get(
    '/api/v1/household/assist',
    { config: { policy: 'user' }, schema: { tags, response: { 200: assistListSchema } } },
    async (req) => list(req.auth!.user.id),
  );

  r.post(
    '/api/v1/household/members/:id/assist',
    {
      config: { policy: 'user', reauth: true, rateLimit: { max: 10, timeWindow: '1 hour' } },
      schema: { tags, params: idParams, response: { 200: assistListSchema } },
    },
    async (req) => {
      await requestAssist(ctx, req.auth!.user, req.params.id);
      return list(req.auth!.user.id);
    },
  );

  r.post(
    '/api/v1/household/assist/:id/accept',
    { config: { policy: 'user' }, schema: { tags, params: idParams, response: { 200: assistListSchema } } },
    async (req) => {
      await acceptAssist(ctx, req.auth!.user, req.params.id);
      return list(req.auth!.user.id);
    },
  );

  r.post(
    '/api/v1/household/assist/:id/end',
    { config: { policy: 'user' }, schema: { tags, params: idParams, response: { 200: assistListSchema } } },
    async (req) => {
      await endAssist(ctx, req.auth!.user, req.params.id);
      return list(req.auth!.user.id);
    },
  );

  r.get(
    '/api/v1/household/assist/:id',
    { config: { policy: 'user' }, schema: { tags, params: idParams, response: { 200: assistViewSchema } } },
    async (req) => assistView(ctx, req.auth!.user, req.params.id),
  );

  r.put(
    '/api/v1/household/assist/:id/checklist/:itemKey',
    {
      config: { policy: 'user', rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: {
        tags,
        params: idParams.extend({ itemKey: z.string().min(1).max(100) }),
        body: assistChecklistUpdateSchema,
        response: { 200: assistViewSchema },
      },
    },
    async (req) => {
      await assistChecklist(ctx, req.auth!.user, req.params.id, req.params.itemKey, req.body.state);
      return assistView(ctx, req.auth!.user, req.params.id);
    },
  );

  r.patch(
    '/api/v1/household/assist/:id/tasks/:taskId',
    {
      config: { policy: 'user' },
      schema: {
        tags,
        params: idParams.extend({ taskId: z.string().min(1).max(64) }),
        body: assistTaskUpdateSchema,
        response: { 200: assistViewSchema },
      },
    },
    async (req) => {
      await assistTask(ctx, req.auth!.user, req.params.id, req.params.taskId, req.body.status);
      return assistView(ctx, req.auth!.user, req.params.id);
    },
  );
}
