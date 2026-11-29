import type { SelfAudit } from '@hirz/shared';

/** "Hirz health" checks (PLAN §2.12, ADR 0017). Pure: the route gathers the inputs. */

export interface SelfAuditInput {
  now: number;
  publicUrl: string;
  masterKeySource: 'env' | 'file' | 'data-dir';
  keyBackupConfirmed: boolean;
  dialect: 'sqlite' | 'pg';
  backupsConfigured: boolean;
  lastBackupAt: number | null;
  lastBackupFailed: boolean;
  canRestoreTest: boolean;
  lastRestore: { at: number; result: string } | null;
  auditChainValid: boolean;
  demoMode: boolean;
  providersEnabled: number;
  updateCheck: boolean;
}

const DAY = 86_400_000;
type Check = SelfAudit['checks'][number];

/** Loopback, RFC 1918 / ULA addresses and `.local`/`.lan`/`.home.arpa` names count as local. */
export function isLocalHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (/\.(local|lan|home\.arpa|internal)$/.test(h)) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h))
    return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(h);
  if (h.includes(':')) return h === '::1' || /^f[cd]/.test(h) || h.startsWith('fe80');
  return false;
}

export function selfAudit(i: SelfAuditInput): Check[] {
  const url = new URL(i.publicUrl);
  const local = isLocalHost(url.hostname);
  const https = url.protocol === 'https:';
  const days = (t: number) => Math.floor((i.now - t) / DAY);
  const c = (key: string, status: Check['status'], values: Check['values'] = {}): Check => ({
    key,
    status,
    values,
  });

  const checks: Check[] = [
    https ? c('tls', 'ok') : c('tls', local ? 'warn' : 'fail', { host: url.hostname }),
    c('exposure', local ? 'ok' : 'info', { host: url.hostname }),
    i.keyBackupConfirmed ? c('master_key_backup', 'ok') : c('master_key_backup', 'fail'),
    i.masterKeySource === 'data-dir'
      ? c('master_key_location', 'warn')
      : c('master_key_location', 'ok', { source: i.masterKeySource }),
  ];

  if (i.dialect === 'pg') checks.push(c('backups', 'info', { dialect: 'pg' }));
  else if (!i.backupsConfigured) checks.push(c('backups', 'fail'));
  else if (i.lastBackupAt === null) checks.push(c('backups', 'warn', { days: -1 }));
  else
    checks.push(
      c('backups', i.lastBackupFailed || i.now - i.lastBackupAt > 2 * DAY ? 'warn' : 'ok', {
        days: days(i.lastBackupAt),
      }),
    );

  if (i.dialect === 'sqlite' && i.backupsConfigured) {
    if (!i.canRestoreTest) checks.push(c('restore_test', 'warn', { reason: 'not_decryptable' }));
    else if (!i.lastRestore) checks.push(c('restore_test', 'warn', { reason: 'never' }));
    else if (i.lastRestore.result !== 'ok')
      checks.push(c('restore_test', 'fail', { reason: i.lastRestore.result }));
    else
      checks.push(
        c('restore_test', i.now - i.lastRestore.at > 35 * DAY ? 'warn' : 'ok', {
          days: days(i.lastRestore.at),
        }),
      );
  }

  checks.push(
    i.auditChainValid ? c('audit_chain', 'ok') : c('audit_chain', 'fail'),
    c('demo_mode', i.demoMode ? 'warn' : 'ok'),
    c('providers', 'info', { count: i.providersEnabled }),
    c('updates', 'info', { enabled: i.updateCheck ? 1 : 0 }),
  );
  return checks;
}
