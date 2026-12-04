import type { FastifyInstance } from 'fastify';
import { HirzError, type HirzConfig } from '@hirz/shared';

/**
 * Strict browser security headers (PLAN §5.3). No inline scripts/styles anywhere; Trusted Types enforced
 * (the web app installs a same-origin-only default policy for its service worker URL).
 */
export function buildCsp(): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "require-trusted-types-for 'script'",
    'trusted-types default',
  ].join('; ');
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function registerSecurity(app: FastifyInstance, config: HirzConfig): void {
  const csp = buildCsp();
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('Content-Security-Policy', csp);
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Embedder-Policy', 'require-corp');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    if (config.secureCookies)
      reply.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  // CSRF layer 1 (ADR 0002): every state-changing API request must come from our own origin.
  app.addHook('onRequest', async (req) => {
    if (!UNSAFE.has(req.method) || !req.url.startsWith('/api/')) return;
    const origin = req.headers.origin;
    // The CLI (ADR 0020) and scripts with a personal API token (ADR 0040) send no Origin. Without cookies there is no ambient credential to forge, and
    // browsers can't attach an Authorization header cross-origin without a CORS preflight we never allow.
    if (origin === undefined && req.headers.cookie === undefined) {
      const auth = req.headers.authorization;
      if (
        auth?.startsWith('Bearer hirz_dev_') ||
        auth?.startsWith('Bearer hirz_pat_') ||
        auth?.startsWith('Bearer hirz_agt_') ||
        auth?.startsWith('Bearer hirz_pst_') ||
        req.url === '/api/v1/cli/enroll' ||
        req.url === '/api/agent/v1/enroll' ||
        req.url === '/api/agent/v1/posture/enroll' ||
        // One-time outside-check code in the body (ADR 0024 amendment 2.6e): no ambient credential.
        req.url === '/api/agent/v1/outside/task' ||
        req.url === '/api/agent/v1/outside/result'
      )
        return;
    }
    if (origin !== config.origin) throw new HirzError('origin_invalid');
  });
}
