import { randomInt } from 'node:crypto';
import {
  decrypt,
  deriveServerKeys,
  encrypt,
  fromBase64Url,
  makeKeyCheck,
  toBase64Url,
  unwrapKey,
  verifyKeyCheck,
  blindIndex,
  type AadContext,
  type ServerKeys,
} from '@hirz/crypto';
import { AuditLog, migrateDatabase, openDatabase, type HirzDb, type MigrateResult } from '@hirz/db';
import type { HirzConfig } from '@hirz/shared';
import { resolveMasterKey, type MasterKey } from './keys.ts';
import { BreachService } from './breaches/service.ts';
import { loadPlaybooks, type Playbook } from './breaches/playbooks.ts';
import { Egress } from './egress/egress.ts';
import { JobQueue } from './jobs/queue.ts';
import { Worker } from './jobs/worker.ts';
import type { Transport } from './egress/transport.ts';
import { BreachesRepo } from './repos/breaches.ts';
import { ChallengesRepo } from './repos/challenges.ts';
import { CredentialsRepo } from './repos/credentials.ts';
import { IdentitiesRepo } from './repos/identities.ts';
import { META, MetaRepo } from './repos/meta.ts';
import { ProvidersRepo } from './repos/providers.ts';
import { SessionsRepo } from './repos/sessions.ts';
import { UsersRepo, type UserRow } from './repos/users.ts';
import { VaultRepo } from './repos/vault.ts';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface AppContext {
  config: HirzConfig;
  h: HirzDb;
  masterKey: MasterKey;
  keys: ServerKeys;
  audit: AuditLog;
  meta: MetaRepo;
  users: UsersRepo;
  sessions: SessionsRepo;
  challenges: ChallengesRepo;
  credentials: CredentialsRepo;
  providers: ProvidersRepo;
  egress: Egress;
  identities: IdentitiesRepo;
  vault: VaultRepo;
  breaches: BreachesRepo;
  jobs: JobQueue;
  /** Created stopped; main.ts starts it. Tests call `worker.runDue()`. */
  worker: Worker;
  breachService: BreachService;
  playbooks: Playbook[];
  migration: MigrateResult;
  /** One-time first-run code (ADR 0007); undefined once setup is complete. */
  setupCode: string | undefined;
  ipHash(ip: string): Promise<string>;
  userDek(user: Pick<UserRow, 'id' | 'dekWrapped'>): Promise<Uint8Array>;
  encryptFor(user: Pick<UserRow, 'id' | 'dekWrapped'>, value: string, aad: AadContext): Promise<Buffer>;
  decryptFor(user: Pick<UserRow, 'id' | 'dekWrapped'>, blob: Uint8Array, aad: AadContext): Promise<string>;
  isSetupComplete(): Promise<boolean>;
  close(): Promise<void>;
}

export function generateSetupCode(): string {
  return Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

export class MasterKeyMismatchError extends Error {
  constructor() {
    super(
      'The master key does not match this database. Restore the correct HIRZ_MASTER_KEY / master.key ' +
        '(data encrypted under another key cannot be read).',
    );
    this.name = 'MasterKeyMismatchError';
  }
}

export interface ContextOptions {
  /** Outbound transport override (tests). */
  transport?: Transport;
  /** Provider call spacing override (tests). */
  rateGateMs?: { hibp?: number; xposedornot?: number };
}

export async function createContext(config: HirzConfig, opts: ContextOptions = {}): Promise<AppContext> {
  const h = openDatabase(config.db);
  try {
    const migration = await migrateDatabase(h);
    const meta = new MetaRepo(h);
    const masterKey = await resolveMasterKey(config);
    const keys = await deriveServerKeys(masterKey.key);

    const kcv = await meta.get(META.kekCheck);
    if (kcv === undefined) {
      await meta.set(META.kekCheck, toBase64Url(await makeKeyCheck(keys.kek)));
      await meta.set(META.keyGenerated, String(masterKey.source === 'data-dir'));
    } else if (!(await verifyKeyCheck(keys.kek, fromBase64Url(kcv)))) {
      throw new MasterKeyMismatchError();
    }

    const users = new UsersRepo(h);
    const credentials = new CredentialsRepo(h);
    const providers = new ProvidersRepo(h, keys.settings);
    const egress = new Egress({ providers, enabled: !config.demoMode, transport: opts.transport });
    const identities = new IdentitiesRepo(h);
    const breaches = new BreachesRepo(h);
    const jobs = new JobQueue(h);
    const playbooks = loadPlaybooks();
    let setupCompleteCache = (await meta.get(META.setupComplete)) === 'true';

    const ctx: AppContext = {
      config,
      h,
      masterKey,
      keys,
      audit: new AuditLog(h),
      meta,
      users,
      sessions: new SessionsRepo(h, {
        idleSeconds: config.sessionIdleSeconds,
        absoluteSeconds: config.sessionAbsoluteSeconds,
      }),
      challenges: new ChallengesRepo(h),
      credentials,
      providers,
      egress,
      identities,
      vault: new VaultRepo(h),
      breaches,
      jobs,
      playbooks,
      // Assigned below: both need `ctx` for decryption.
      breachService: undefined as unknown as BreachService,
      worker: undefined as unknown as Worker,
      migration,
      setupCode: setupCompleteCache ? undefined : (config.setupToken ?? generateSetupCode()),
      ipHash: (ip) => blindIndex(keys.bidx, 'audit.ip', ip),
      userDek: (user) => unwrapKey(keys.kek, user.dekWrapped, { table: 'users', rowId: user.id }),
      async encryptFor(user, value, aad) {
        return Buffer.from(await encrypt(await ctx.userDek(user), value, aad));
      },
      async decryptFor(user, blob, aad) {
        return new TextDecoder().decode(await decrypt(await ctx.userDek(user), blob, aad));
      },
      async isSetupComplete() {
        if (setupCompleteCache) return true;
        const admin = await users.firstAdmin();
        if (!admin) return false;
        const confirmed = (await meta.get(META.keyBackupConfirmedAt)) !== undefined;
        if (confirmed && (await credentials.hasUsableCredential(admin.id))) {
          await meta.set(META.setupComplete, 'true');
          setupCompleteCache = true;
          ctx.setupCode = undefined;
          return true;
        }
        return false;
      },
      async close() {
        await ctx.worker.stop();
        await h.close();
      },
    };
    ctx.breachService = new BreachService({
      identities,
      breaches,
      users,
      providers,
      meta,
      queue: jobs,
      egress,
      decryptFor: (u, b, a) => ctx.decryptFor(u, b, a),
      rateGateMs: opts.rateGateMs,
    });
    ctx.worker = new Worker({
      queue: jobs,
      handlers: { ...ctx.breachService.handlers },
      schedules: [...ctx.breachService.schedules],
    });
    return ctx;
  } catch (e) {
    await h.close();
    throw e;
  }
}
