import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  agentConfigSchema,
  agentCreatedSchema,
  agentCreateSchema,
  agentEnrolledSchema,
  agentEnrollSchema,
  agentReportSchema,
  deviceUpdateSchema,
  HirzError,
  networkConsentSchema,
  networkCreateSchema,
  networkListSchema,
  networkUpdateSchema,
  wifiSettingsSchema,
  routerSettingsSchema,
  outsideCodeSchema,
  outsideConsentSchema,
  outsideResultSchema,
  outsideTaskRequestSchema,
  outsideTaskSchema,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });
const agentParams = z.object({ id: z.string().min(1).max(64), agentId: z.string().min(1).max(64) });
const deviceParams = z.object({ id: z.string().min(1).max(64), deviceId: z.string().min(1).max(64) });
const MAX_NETWORKS = 10;
const MAX_AGENTS = 5;

/** Home network (PLAN §2.6, ADR 0024): user routes and the agent API. */
export function networkRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const S = ctx.networkService;
  const list = async (userId: string) => ({ networks: await S.list(userId) });
  const audit = (actor: string, action: string, target: string, meta?: Record<string, unknown>) =>
    ctx.audit.append({ action, actor, target, ...(meta ? { meta } : {}) });

  r.get(
    '/api/v1/networks',
    { config: { policy: 'user' }, schema: { tags: ['network'], response: { 200: networkListSchema } } },
    async (req) => list(req.auth!.user.id),
  );

  r.post(
    '/api/v1/networks',
    {
      config: { policy: 'user', reauth: true, rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags: ['network'], body: networkCreateSchema, response: { 200: networkListSchema } },
    },
    async (req) => {
      const u = req.auth!.user.id;
      if ((await S.visible(u)).length >= MAX_NETWORKS) throw new HirzError('conflict');
      const n = await S.create(u, req.body);
      await audit(u, 'network.add', n.id, { cidrs: n.cidrs.length });
      return list(u);
    },
  );

  r.patch(
    '/api/v1/networks/:id',
    {
      config: { policy: 'user', reauth: true },
      schema: {
        tags: ['network'],
        params: idParams,
        body: networkUpdateSchema,
        response: { 200: networkListSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.update(await S.require(u, req.params.id, true), req.body);
      await audit(u, 'network.update', req.params.id);
      return list(u);
    },
  );

  // Wi-Fi facts are the user's own description of their network: no re-auth (ADR 0024 amendment 2.6c).
  r.put(
    '/api/v1/networks/:id/wifi',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['network'],
        params: idParams,
        body: wifiSettingsSchema,
        response: { 200: networkListSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.setWifi(await S.require(u, req.params.id, true), req.body);
      await audit(u, 'network.wifi', req.params.id);
      return list(u);
    },
  );

  r.put(
    '/api/v1/networks/:id/router-settings',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['network'],
        params: idParams,
        body: routerSettingsSchema,
        response: { 200: networkListSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      if (req.body.firmwareUpdatedAt !== null && req.body.firmwareUpdatedAt > Date.now() + 86_400_000)
        throw new HirzError('validation');
      await S.setRouterSettings(await S.require(u, req.params.id, true), req.body);
      await audit(u, 'network.router_settings', req.params.id);
      return list(u);
    },
  );

  // ---- Check from outside (ADR 0024 amendment 2.6e) ----

  r.post(
    '/api/v1/networks/:id/outside/consent',
    {
      config: { policy: 'user', reauth: true },
      schema: {
        tags: ['network'],
        params: idParams,
        body: outsideConsentSchema,
        response: { 200: networkListSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.outsideConsent(await S.require(u, req.params.id, true), req.body.ip);
      await audit(u, 'network.outside_consent', req.params.id);
      return list(u);
    },
  );

  r.post(
    '/api/v1/networks/:id/outside/check',
    {
      config: { policy: 'user', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['network'], params: idParams, response: { 200: networkListSchema } },
    },
    async (req) => {
      const u = req.auth!.user.id;
      await S.requestServerCheck(await S.require(u, req.params.id, true));
      await audit(u, 'network.outside_check', req.params.id);
      return list(u);
    },
  );

  r.post(
    '/api/v1/networks/:id/outside/code',
    {
      config: { policy: 'user', reauth: true, rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['network'], params: idParams, response: { 200: outsideCodeSchema } },
    },
    async (req) => {
      const u = req.auth!.user.id;
      const out = await S.outsideCode(await S.require(u, req.params.id, true));
      await audit(u, 'network.outside_code', req.params.id);
      return out;
    },
  );

  r.post(
    '/api/v1/networks/:id/consent',
    {
      config: { policy: 'user', reauth: true },
      schema: {
        tags: ['network'],
        params: idParams,
        body: networkConsentSchema,
        response: { 200: networkListSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      const n = await S.require(u, req.params.id, true);
      await S.consent(n, u);
      await audit(u, 'network.consent', n.id, { cidrs: n.cidrs });
      return list(u);
    },
  );

  r.delete(
    '/api/v1/networks/:id',
    { config: { policy: 'user', reauth: true }, schema: { tags: ['network'], params: idParams } },
    async (req, reply) => {
      const u = req.auth!.user.id;
      const n = await S.require(u, req.params.id, true);
      await ctx.network.deleteNetwork(n.id);
      await audit(u, 'network.remove', n.id);
      return reply.status(204).send();
    },
  );

  r.post(
    '/api/v1/networks/:id/agents',
    {
      config: { policy: 'user', reauth: true, rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['network'],
        params: idParams,
        body: agentCreateSchema,
        response: { 200: agentCreatedSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      const n = await S.require(u, req.params.id, true);
      if ((await ctx.network.agentsFor([n.id])).length >= MAX_AGENTS) throw new HirzError('conflict');
      const created = await S.createAgent(n, req.body.name, u);
      await audit(u, 'agent.add', created.agent.id, { network: n.id });
      return created;
    },
  );

  r.delete(
    '/api/v1/networks/:id/agents/:agentId',
    { config: { policy: 'user', reauth: true }, schema: { tags: ['network'], params: agentParams } },
    async (req, reply) => {
      const u = req.auth!.user.id;
      const n = await S.require(u, req.params.id, true);
      const a = await ctx.network.agent(req.params.agentId);
      if (!a || a.networkId !== n.id) throw new HirzError('not_found');
      await ctx.network.deleteAgent(a.id);
      await audit(u, 'agent.revoke', a.id);
      return reply.status(204).send();
    },
  );

  r.patch(
    '/api/v1/networks/:id/devices/:deviceId',
    {
      config: { policy: 'user' },
      schema: {
        tags: ['network'],
        params: deviceParams,
        body: deviceUpdateSchema,
        response: { 200: networkListSchema },
      },
    },
    async (req) => {
      const u = req.auth!.user.id;
      const n = await S.require(u, req.params.id, true);
      await S.setTrust(n, req.params.deviceId, req.body.trusted);
      await audit(u, 'net_device.trust', req.params.deviceId, { trusted: req.body.trusted });
      return list(u);
    },
  );

  // ---- Agent API (ADR 0024) ----

  r.post(
    '/api/agent/v1/enroll',
    {
      config: { policy: 'public', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['agent'], body: agentEnrollSchema, response: { 200: agentEnrolledSchema } },
    },
    async (req) => {
      const out = await S.enroll(req.body.code, req.body.version, req.body.platform);
      await ctx.audit.append({ action: 'agent.enrolled', actor: null, target: out.agentId });
      return out;
    },
  );

  r.get(
    '/api/agent/v1/config',
    { config: { policy: 'agent' }, schema: { tags: ['agent'], response: { 200: agentConfigSchema } } },
    async (req) => S.config(req.agent!.agentId, req.agent!.networkId),
  );

  // The outside check authenticates with its one-time code in the body (like enrolment).
  r.post(
    '/api/agent/v1/outside/task',
    {
      config: { policy: 'public', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['agent'], body: outsideTaskRequestSchema, response: { 200: outsideTaskSchema } },
    },
    async (req) => S.outsideTask(req.body.code),
  );

  r.post(
    '/api/agent/v1/outside/result',
    {
      config: { policy: 'public', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['agent'], body: outsideResultSchema },
    },
    async (req, reply) => {
      await S.outsideResult(req.body.code, req.body.openPorts, req.ip);
      await ctx.audit.append({ action: 'network.outside_result', actor: null, target: null });
      return reply.status(204).send();
    },
  );

  r.post(
    '/api/agent/v1/report',
    {
      config: { policy: 'agent', rateLimit: { max: 30, timeWindow: '1 minute' } },
      bodyLimit: 2 * 1024 * 1024,
      schema: { tags: ['agent'], body: agentReportSchema },
    },
    async (req, reply) => {
      const r2 = await S.report(req.agent!.agentId, req.agent!.networkId, req.body, Date.now(), req.ip);
      return reply.status(200).send(r2);
    },
  );
}
