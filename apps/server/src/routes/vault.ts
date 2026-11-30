import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { newId } from '@hirz/db';
import {
  csWrapCreateSchema,
  csWrapListSchema,
  HirzError,
  importCreateSchema,
  importListSchema,
  importSummarySchema,
  PWNED_PREFIX_RE,
  vaultOverviewSchema,
  type ImportSummary,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { EgressError } from '../egress/egress.ts';
import { assertRecentReauth } from '../plugins/auth.ts';
import type { CsWrapRow, VaultImportRow } from '../repos/vault.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });
const PWNED_TTL_MS = 24 * 3600_000;
const PWNED_CACHE_MAX = 500;

const toSummary = (r: VaultImportRow): ImportSummary => ({
  id: r.id,
  sourceType: r.sourceType as ImportSummary['sourceType'],
  via: r.via,
  importedAt: r.importedAt,
  entryCount: r.entryCount,
  summary: r.summaryJson as ImportSummary['summary'],
});
const toWrap = ({ userId: _u, ...w }: CsWrapRow) => w;

/** Zero-knowledge imports (PLAN §5.1, ADR 0012). The server only ever sees derived facts. */
export function vaultRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ---- Client Secret wraps (opaque blobs; the server can't unwrap them) ----

  r.get(
    '/api/v1/me/client-secret',
    { config: { policy: 'user' }, schema: { tags: ['vault'], response: { 200: csWrapListSchema } } },
    async (req) => ({ wraps: (await ctx.vault.wraps(req.auth!.user.id)).map(toWrap) }),
  );

  r.post(
    '/api/v1/me/client-secret/wraps',
    {
      config: { policy: 'user' },
      schema: { tags: ['vault'], body: csWrapCreateSchema, response: { 200: csWrapListSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      const existing = await ctx.vault.wraps(auth.user.id);
      // A new unlock method for an existing secret is a key operation (PLAN §5.3).
      if (existing.length > 0) assertRecentReauth(auth);
      const { kind, credentialId, salt, wrapped } = req.body;
      if (kind === 'prf') {
        const pk = await ctx.credentials.passkeyByCredentialId(credentialId!);
        if (!pk || pk.userId !== auth.user.id || !pk.prfSupported) throw new HirzError('validation');
      }
      await ctx.vault.addWrap({
        id: newId('csw'),
        userId: auth.user.id,
        kind,
        credentialId,
        salt,
        wrapped,
        createdAt: Date.now(),
      });
      if (existing.length === 0) await ctx.users.update(auth.user.id, { csMode: kind });
      await ctx.audit.append({ action: 'client_secret.wrap_added', actor: auth.user.id, meta: { kind } });
      return { wraps: (await ctx.vault.wraps(auth.user.id)).map(toWrap) };
    },
  );

  r.delete(
    '/api/v1/me/client-secret/wraps/:id',
    { config: { policy: 'user', reauth: true }, schema: { tags: ['vault'], params: idParams } },
    async (req, reply) => {
      const auth = req.auth!;
      // Removing the last unlock method would orphan every import: that's an explicit reset instead.
      if ((await ctx.vault.otherWrapCount(auth.user.id, req.params.id)) === 0)
        throw new HirzError('conflict');
      if (!(await ctx.vault.deleteWrap(auth.user.id, req.params.id))) throw new HirzError('not_found');
      await ctx.audit.append({ action: 'client_secret.wrap_removed', actor: auth.user.id });
      return reply.status(204).send();
    },
  );

  r.post(
    '/api/v1/me/client-secret/reset',
    {
      config: { policy: 'user', reauth: true },
      schema: { tags: ['vault'], body: z.object({ confirm: z.literal(true) }).strict() },
    },
    async (req, reply) => {
      const auth = req.auth!;
      await ctx.vault.deleteAllImports(auth.user.id);
      await ctx.vault.deleteAllWraps(auth.user.id);
      await ctx.accountService.syncFromVault(auth.user.id);
      await ctx.users.update(auth.user.id, { csMode: 'none' });
      await ctx.audit.append({ action: 'client_secret.reset', actor: auth.user.id });
      return reply.status(204).send();
    },
  );

  // ---- Imports ----

  r.post(
    '/api/v1/imports',
    {
      config: { policy: 'user', cli: true, rateLimit: { max: 20, timeWindow: '1 minute' } },
      bodyLimit: 10 * 1024 * 1024,
      schema: { tags: ['vault'], body: importCreateSchema, response: { 200: importSummarySchema } },
    },
    async (req) => {
      const auth = req.auth!;
      // Tags are keyed by the Client Secret: without one there's nothing to correlate them with.
      if ((await ctx.vault.wraps(auth.user.id)).length === 0) throw new HirzError('conflict');
      // Household tags only count from a member who holds the current HRK (ADR 0019).
      const holdsHrk = !!(await ctx.households.membership(auth.user.id))?.hrkWrapped;
      const body = {
        ...req.body,
        // A device token always records `cli`, whatever the body says (ADR 0020).
        via: auth.deviceId ? ('cli' as const) : req.body.via,
        entries: holdsHrk
          ? req.body.entries
          : req.body.entries.map((e) => ({ ...e, householdReuseTag: null })),
      };
      const row = await ctx.vault.createImport(auth.user.id, body);
      await ctx.accountService.syncFromVault(auth.user.id);
      await ctx.audit.append({
        action: 'vault.import',
        actor: auth.user.id,
        target: row.id,
        meta: { source: row.sourceType, via: row.via, entries: row.entryCount },
      });
      return toSummary(row);
    },
  );

  r.get(
    '/api/v1/imports',
    { config: { policy: 'user' }, schema: { tags: ['vault'], response: { 200: importListSchema } } },
    async (req) => ({ imports: (await ctx.vault.imports(req.auth!.user.id)).map(toSummary) }),
  );

  r.delete(
    '/api/v1/imports/:id',
    { config: { policy: 'user' }, schema: { tags: ['vault'], params: idParams } },
    async (req, reply) => {
      const auth = req.auth!;
      const row = await ctx.vault.importOwnedBy(auth.user.id, req.params.id);
      if (!row) throw new HirzError('not_found');
      await ctx.vault.deleteImport(row.id);
      await ctx.accountService.syncFromVault(auth.user.id);
      await ctx.audit.append({ action: 'vault.import_deleted', actor: auth.user.id, target: row.id });
      return reply.status(204).send();
    },
  );

  r.get(
    '/api/v1/vault/overview',
    { config: { policy: 'user' }, schema: { tags: ['vault'], response: { 200: vaultOverviewSchema } } },
    async (req) => ctx.vault.overview(req.auth!.user.id),
  );

  // ---- Pwned Passwords k-anonymity proxy (keeps CSP connect-src 'self') ----

  const cache = new Map<string, { at: number; body: string }>();
  r.get(
    '/api/v1/pwned/range/:prefix',
    {
      // One request per distinct prefix in a vault: large vaults need a high ceiling.
      config: { policy: 'user', cli: true, rateLimit: { max: 3000, timeWindow: '1 minute' } },
      schema: { tags: ['vault'], params: z.object({ prefix: z.string().regex(PWNED_PREFIX_RE) }) },
    },
    async (req, reply) => {
      const { prefix } = req.params;
      const hit = cache.get(prefix);
      let body: string;
      if (hit && Date.now() - hit.at < PWNED_TTL_MS) {
        body = hit.body;
      } else {
        try {
          const res = await ctx.egress.request(
            'pwned_passwords',
            `https://api.pwnedpasswords.com/range/${prefix}`,
            {
              headers: { 'add-padding': 'true', accept: 'text/plain' },
            },
          );
          if (res.status !== 200) throw new HirzError('upstream_failed');
          // Pass through only well-formed "SUFFIX:COUNT" lines.
          body = res.body
            .toString('utf8')
            .split(/\r?\n/)
            .filter((l) => /^[0-9A-F]{35}:\d{1,10}$/.test(l.trim()))
            .join('\n');
        } catch (e) {
          if (e instanceof EgressError) {
            throw new HirzError(
              ['provider_disabled', 'egress_disabled'].includes(e.code)
                ? 'provider_disabled'
                : 'upstream_failed',
            );
          }
          throw e;
        }
        if (cache.size >= PWNED_CACHE_MAX) cache.delete(cache.keys().next().value!);
        cache.set(prefix, { at: Date.now(), body });
      }
      return reply
        .header('cache-control', 'private, max-age=86400')
        .type('text/plain; charset=utf-8')
        .send(body);
    },
  );
}
