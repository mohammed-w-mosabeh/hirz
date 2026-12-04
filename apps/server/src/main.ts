import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from '@hirz/shared';
import { buildApp } from './app.ts';
import { BackupError } from './backup/format.ts';
import { restoreFromFile } from './backup/service.ts';
import { createContext, MasterKeyMismatchError } from './context.ts';

/** `main.ts backup` / `main.ts restore <file>` (ADR 0017). Run restore with the server stopped. */
async function cli(command: string, args: string[], config: ReturnType<typeof loadConfig>): Promise<number> {
  if (command === 'restore') {
    const file = args[0];
    if (!file) {
      console.error('usage: restore <file.hirzbak.age>');
      return 64;
    }
    const r = await restoreFromFile(config, file);
    process.stdout.write(
      `Restored backup from ${new Date(r.manifest.createdAt).toISOString()} into ${r.restored}.` + '\n',
    );
    if (r.previous) process.stdout.write(`The previous database was kept at ${r.previous}.` + '\n');
    return 0;
  }
  const ctx = await createContext(config);
  try {
    const row = await ctx.backups.run();
    process.stdout.write(`Backup written: ${row.target} (${row.size} bytes)` + '\n');
    return 0;
  } finally {
    await ctx.close();
  }
}

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(e.message);
      process.exit(78); // EX_CONFIG
    }
    throw e;
  }
  config.webDir ??= fileURLToPath(new URL('../../web/dist', import.meta.url));
  const [command, ...args] = process.argv.slice(2);
  if (command === 'backup' || command === 'restore') {
    try {
      process.exit(await cli(command, args, config));
    } catch (e) {
      console.error(e instanceof BackupError ? `Backup error: ${e.code}` : e);
      process.exit(1);
    }
  }

  let ctx;
  try {
    ctx = await createContext(config);
  } catch (e) {
    if (e instanceof MasterKeyMismatchError) {
      console.error(e.message);
      process.exit(78);
    }
    throw e;
  }
  const app = await buildApp(ctx);

  if (ctx.migration.backupPath)
    app.log.info({ path: ctx.migration.backupPath }, 'pre-migration backup written');
  for (const p of ctx.plugins.list())
    app.log.info({ plugin: p.id, hosts: p.def.hosts }, 'provider plugin loaded');
  for (const e of ctx.plugins.errors)
    app.log.warn({ file: e.file, error: e.error }, 'provider plugin skipped');
  if (config.db.dialect === 'pg') app.log.warn('Postgres: take pg_dump backups before upgrades');
  if (ctx.masterKey.generatedFile) {
    app.log.warn(
      { file: ctx.masterKey.generatedFile },
      'Master key is stored in the data directory. Back it up separately — losing it means losing encrypted data.',
    );
  }
  if (!(await ctx.isSetupComplete()) && ctx.setupCode && !config.setupToken) {
    // Intentionally visible in container logs (ADR 0007). Not a long-term secret.
    app.log.info(`First-run setup code: ${ctx.setupCode}  — open ${config.publicUrl} to finish setup`);
  }

  const cleanup = setInterval(() => {
    void ctx.sessions.purgeExpired().catch(() => {});
    void ctx.jobs.purgeDone().catch(() => {});
    void ctx.households.deleteExpiredInvites(Date.now()).catch(() => {});
  }, 60 * 60_000);
  cleanup.unref();

  ctx.worker.setLogger(app.log.child({ module: 'jobs' }));
  ctx.worker.start();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    clearInterval(cleanup);
    await app.close();
    await ctx.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.host, port: config.port });
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
