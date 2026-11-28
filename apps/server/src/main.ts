import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from '@hirz/shared';
import { buildApp } from './app.ts';
import { createContext, MasterKeyMismatchError } from './context.ts';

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
