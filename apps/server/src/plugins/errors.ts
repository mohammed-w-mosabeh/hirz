import type { FastifyError, FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { HirzError, PROBLEM_CONTENT_TYPE, type Problem } from '@hirz/shared';

/** All errors leave as RFC 9457 problem+json with stable codes; internals are never exposed. */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError, req, reply) => {
    let problem: Problem;
    if (err instanceof HirzError) {
      problem = err.toProblem(req.url);
    } else if (hasZodFastifySchemaValidationErrors(err)) {
      problem = new HirzError(
        'validation',
        undefined,
        err.validation.map((v) => ({
          path: [v.instancePath.replace(/^\//, '').replace(/\//g, '.')].filter(Boolean).join('.') || '(root)',
          message: v.message ?? 'invalid',
        })),
      ).toProblem(req.url);
    } else if (err.statusCode === 429) {
      problem = new HirzError('rate_limited').toProblem(req.url);
    } else if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      problem = new HirzError(err.statusCode === 404 ? 'not_found' : 'bad_request').toProblem(req.url);
      problem.status = err.statusCode;
    } else {
      req.log.error({ err }, 'unhandled error');
      problem = new HirzError('internal').toProblem(req.url);
    }
    void reply.status(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem);
  });
}
