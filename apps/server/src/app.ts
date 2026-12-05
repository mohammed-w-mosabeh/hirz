import { existsSync } from 'node:fs';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { HirzError, PROBLEM_CONTENT_TYPE } from '@hirz/shared';
import type { AppContext } from './context.ts';
import { registerAuth } from './plugins/auth.ts';
import { Backoff } from './plugins/backoff.ts';
import { registerErrorHandling } from './plugins/errors.ts';
import { registerSecurity } from './plugins/security.ts';
import { adminRoutes } from './routes/admin.ts';
import { healthRoutes } from './routes/health.ts';
import { identityRoutes } from './routes/identities.ts';
import { passkeyRoutes } from './routes/passkey.ts';
import { passwordRoutes } from './routes/password.ts';
import { providerRoutes } from './routes/providers.ts';
import { sessionRoutes } from './routes/session.ts';
import { setupRoutes } from './routes/setup.ts';
import { vaultRoutes } from './routes/vault.ts';
import { accountRoutes } from './routes/accounts.ts';
import { securityKeyRoutes } from './routes/security-keys.ts';
import { drillRoutes } from './routes/drills.ts';
import { hibpDomainRoutes } from './routes/hibp-domains.ts';
import { networkRoutes } from './routes/network.ts';
import { domainRoutes } from './routes/domains.ts';
import { deviceRoutes } from './routes/devices.ts';
import { serviceRoutes } from './routes/services.ts';
import { connectedAppRoutes } from './routes/connected-apps.ts';
import { brokerRoutes } from './routes/brokers.ts';
import { handleRoutes } from './routes/handles.ts';
import { programRoutes } from './routes/programs.ts';
import { achievementRoutes } from './routes/achievements.ts';
import { legacyRoutes } from './routes/legacy.ts';
import { tokenRoutes } from './routes/tokens.ts';
import { assistRoutes } from './routes/assist.ts';
import { mcpRoutes } from './routes/mcp.ts';
import { mspRoutes } from './routes/msp.ts';
import { profileRoutes } from './routes/profile.ts';
import { oidcRoutes } from './routes/oidc.ts';
import { findingRoutes } from './routes/findings.ts';
import { checklistRoutes } from './routes/checklist.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { householdRoutes } from './routes/households.ts';
import { cliRoutes } from './routes/cli.ts';
import { dataRoutes } from './routes/data.ts';
import { demoRoutes } from './routes/demo.ts';

/** Never log secrets (PLAN §18.4). Paths cover request headers and any structured log objects. */
const SECRET_KEYS = [
  'password',
  'totp',
  'code',
  'secret',
  'masterKey',
  'setupCode',
  'token',
  'csrfToken',
  'apiKey',
  'cookie',
];
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  // Top-level and one level nested (pino wildcards match exactly one level).
  ...SECRET_KEYS,
  ...SECRET_KEYS.map((k) => `*.${k}`),
];

/**
 * The request URL as logged: path segments that are secrets (invite tokens, Pwned Passwords prefixes)
 * masked, and the query string dropped (the OIDC callback carries `code` and `state`). ADR 0053.
 */
export function logUrl(url: string): string {
  const path = url.split('?')[0]!.split('#')[0]!;
  const masked = path
    .replace(/^(\/api\/v1\/invites\/)[^/]+/, '$1[redacted]')
    .replace(/^(\/join\/)[^/]+/, '$1[redacted]')
    .replace(/^(\/api\/v1\/pwned\/range\/)[^/]+/, '$1[redacted]');
  return path.length < url.length ? `${masked}?[redacted]` : masked;
}

export const LOG_SERIALIZERS = {
  req: (req: { method: string; url: string; hostname?: string; ip?: string }) => ({
    method: req.method,
    url: logUrl(req.url),
    host: req.hostname,
    remoteAddress: req.ip,
  }),
};

export interface BuildOptions {
  logger?: FastifyServerOptions['logger'];
  backoff?: Backoff;
}

export async function buildApp(ctx: AppContext, opts: BuildOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? {
      level: ctx.config.logLevel,
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      serializers: LOG_SERIALIZERS,
    },
    trustProxy: ctx.config.trustProxy,
    bodyLimit: 256 * 1024,
  });
  ctx.egress.log = app.log.child({ module: 'egress' });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cookie);
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    errorResponseBuilder: () => new HirzError('rate_limited'),
  });
  await app.register(swagger, {
    openapi: {
      info: { title: 'Hirz API', version: '0.0.1', license: { name: 'AGPL-3.0' } },
      servers: [{ url: ctx.config.publicUrl }],
      // Personal API tokens (ADR 0040); the browser uses a session cookie + CSRF header.
      components: {
        securitySchemes: {
          apiToken: { type: 'http', scheme: 'bearer', description: 'hirz_pat_… (Settings → API tokens)' },
        },
      },
    },
    transform: jsonSchemaTransform,
  });

  registerErrorHandling(app);
  registerSecurity(app, ctx.config);
  registerAuth(app, ctx);

  const backoff = opts.backoff ?? new Backoff();
  // First: its read-only hook must cover every route registered after it.
  demoRoutes(app, ctx);
  healthRoutes(app, ctx);
  setupRoutes(app, ctx);
  passkeyRoutes(app, ctx, backoff);
  passwordRoutes(app, ctx, backoff);
  sessionRoutes(app, ctx, backoff);
  adminRoutes(app, ctx);
  providerRoutes(app, ctx);
  identityRoutes(app, ctx);
  vaultRoutes(app, ctx);
  accountRoutes(app, ctx);
  securityKeyRoutes(app, ctx);
  drillRoutes(app, ctx);
  hibpDomainRoutes(app, ctx);
  networkRoutes(app, ctx);
  domainRoutes(app, ctx);
  deviceRoutes(app, ctx);
  serviceRoutes(app, ctx);
  connectedAppRoutes(app, ctx);
  brokerRoutes(app, ctx);
  handleRoutes(app, ctx);
  programRoutes(app, ctx);
  achievementRoutes(app, ctx);
  legacyRoutes(app, ctx);
  tokenRoutes(app, ctx);
  assistRoutes(app, ctx);
  mcpRoutes(app, ctx);
  mspRoutes(app, ctx);
  profileRoutes(app, ctx);
  oidcRoutes(app, ctx);
  findingRoutes(app, ctx);
  checklistRoutes(app, ctx);
  notificationRoutes(app, ctx);
  dataRoutes(app, ctx);
  householdRoutes(app, ctx);
  cliRoutes(app, ctx);
  app.get('/api/v1/openapi.json', { config: { policy: 'public' }, schema: { hide: true } }, async () =>
    app.swagger(),
  );

  const webDir = ctx.config.webDir;
  const hasWeb = !!webDir && existsSync(join(webDir, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webDir,
      wildcard: true,
      index: false,
      setHeaders(res, path) {
        const immutable = path.includes(`${join(webDir, 'assets')}`);
        res.header('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    // The root is a directory to @fastify/static (403); serve the SPA shell instead.
    app.get('/', (_req, reply) => reply.header('Cache-Control', 'no-cache').sendFile('index.html'));
  }

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || !hasWeb || req.method !== 'GET') {
      return reply.status(404).type(PROBLEM_CONTENT_TYPE).send(new HirzError('not_found').toProblem(req.url));
    }
    // SPA fallback: client-side routes resolve to index.html.
    return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
  });

  return app;
}
