import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { backupListSchema, deleteConfirmSchema, HirzError, selfAuditSchema } from '@hirz/shared';
import { APP_VERSION } from '../backup/service.ts';
import { BackupError } from '../backup/format.ts';
import type { AppContext } from '../context.ts';
import { exportUser } from '../data/export.ts';
import { purgeUserData } from '../data/purge.ts';
import { selfAudit } from '../data/self-audit.ts';
import { META } from '../repos/meta.ts';

/** Export, delete-everything, backups and self-audit (PLAN §2.12, ADR 0017). */
export function dataRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  /** Deleting data also leaves the household (ADR 0019); the last admin of a shared household can't. */
  const leaveHousehold = async (userId: string) => {
    const m = await ctx.householdService.membershipOf(userId);
    if (m) await ctx.householdService.leave(m, userId);
  };

  r.get(
    '/api/v1/me/export',
    {
      config: { policy: 'user', reauth: true, rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: { tags: ['data'] },
    },
    async (req, reply) => {
      const auth = req.auth!;
      const data = await exportUser(ctx, auth.user);
      await ctx.audit.append({ action: 'me.export', actor: auth.user.id });
      return reply
        .header('cache-control', 'no-store')
        .header(
          'content-disposition',
          `attachment; filename="hirz-export-${data.exportedAt.slice(0, 10)}.json"`,
        )
        .type('application/json; charset=utf-8')
        .send(JSON.stringify(data, null, 2));
    },
  );

  r.post(
    '/api/v1/me/delete-data',
    { config: { policy: 'user', reauth: true }, schema: { tags: ['data'], body: deleteConfirmSchema } },
    async (req, reply) => {
      const auth = req.auth!;
      if (req.body.confirm !== auth.user.handle) throw new HirzError('validation');
      await leaveHousehold(auth.user.id);
      await purgeUserData(ctx.h, auth.user.id);
      await ctx.audit.append({ action: 'me.delete_data', actor: auth.user.id });
      return reply.status(204).send();
    },
  );

  r.delete(
    '/api/v1/me',
    { config: { policy: 'user', reauth: true }, schema: { tags: ['data'], body: deleteConfirmSchema } },
    async (req, reply) => {
      const auth = req.auth!;
      if (req.body.confirm !== auth.user.handle) throw new HirzError('validation');
      // The last admin can't leave: nobody could manage the instance afterwards.
      if (auth.user.role === 'admin' && (await ctx.users.adminCount()) <= 1) throw new HirzError('conflict');
      await leaveHousehold(auth.user.id);
      await purgeUserData(ctx.h, auth.user.id);
      await ctx.users.delete(auth.user.id); // sessions, credentials and the rest cascade
      await ctx.audit.append({ action: 'me.delete_account', actor: auth.user.id });
      return reply.clearCookie('hirz_sid', { path: '/' }).status(204).send();
    },
  );

  r.get(
    '/api/v1/admin/backups',
    { config: { policy: 'admin' }, schema: { tags: ['admin'], response: { 200: backupListSchema } } },
    async () => ({
      configured: ctx.backups.configured,
      canTest: ctx.backups.canTest,
      dialect: ctx.h.dialect,
      backups: (await ctx.backups.list()).map(({ checksum: _c, ...b }) => b),
    }),
  );

  r.post(
    '/api/v1/admin/backups/run',
    {
      config: { policy: 'admin', rateLimit: { max: 3, timeWindow: '1 minute' } },
      schema: { tags: ['admin'] },
    },
    async (req, reply) => {
      if (!ctx.backups.configured) throw new HirzError('conflict');
      try {
        const row = await ctx.backups.run();
        await ctx.audit.append({ action: 'backup.run', actor: req.auth!.user.id, target: row.id });
        return reply.status(201).send({ id: row.id, target: row.target, size: row.size });
      } catch (e) {
        if (e instanceof BackupError) throw new HirzError('upstream_failed');
        throw e;
      }
    },
  );

  r.post(
    '/api/v1/admin/backups/restore-test',
    {
      config: { policy: 'admin', rateLimit: { max: 3, timeWindow: '1 minute' } },
      schema: { tags: ['admin'] },
    },
    async (req) => {
      if (!ctx.backups.canTest) throw new HirzError('conflict');
      const res = await ctx.backups.restoreTest();
      await ctx.audit.append({
        action: 'backup.restore_test',
        actor: req.auth!.user.id,
        meta: { result: res.result },
      });
      return res;
    },
  );

  r.get(
    '/api/v1/admin/self-audit',
    { config: { policy: 'admin' }, schema: { tags: ['admin'], response: { 200: selfAuditSchema } } },
    async () => {
      const backups = await ctx.backups.list(100);
      const last = backups.find((b) => b.status !== 'running');
      const tested = backups.find((b) => b.restoreTestedAt !== null);
      const providers = [...(await ctx.providers.all()).values()].filter((p) => p.enabled).length;
      return {
        version: APP_VERSION,
        checks: selfAudit({
          now: Date.now(),
          publicUrl: ctx.config.publicUrl,
          masterKeySource: ctx.masterKey.source,
          keyBackupConfirmed: (await ctx.meta.get(META.keyBackupConfirmedAt)) !== undefined,
          dialect: ctx.h.dialect,
          backupsConfigured: ctx.backups.configured,
          lastBackupAt: backups.find((b) => b.status === 'ok')?.finishedAt ?? null,
          lastBackupFailed: last?.status === 'failed',
          canRestoreTest: ctx.backups.canTest,
          lastRestore: tested
            ? { at: tested.restoreTestedAt!, result: tested.restoreResult ?? 'internal' }
            : null,
          auditChainValid: (await ctx.audit.verifyChain()).valid,
          demoMode: ctx.config.demoMode,
          providersEnabled: providers,
          updateCheck: ctx.config.updateCheck,
        }),
      };
    },
  );
}
