import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, Info, PlayCircle, ShieldCheck, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BackupList, SelfAudit } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';

const ICON = { ok: CheckCircle2, warn: CircleAlert, fail: XCircle, info: Info } as const;
const TONE = { ok: 'text-ok', warn: 'text-warn', fail: 'text-danger', info: 'text-fg-muted' } as const;

/** Admin → Self-audit ("Hirz health") and backups (PLAN §2.12, ADR 0017). */
export function SelfAuditPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const audit = useQuery({
    queryKey: ['self-audit'],
    staleTime: 0,
    queryFn: () => api.get<SelfAudit>('/admin/self-audit'),
  });
  const backups = useQuery({
    queryKey: ['backups'],
    staleTime: 0,
    queryFn: () => api.get<BackupList>('/admin/backups'),
  });
  const act = async (path: string) => {
    setError(null);
    try {
      await api.post(path);
    } catch (e) {
      setError(e);
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['self-audit'] }),
      qc.invalidateQueries({ queryKey: ['backups'] }),
    ]);
  };
  const b = backups.data;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('selfAudit.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('selfAudit.intro')}</p>
      </div>
      <ErrorMessage error={error ?? audit.error ?? backups.error} />
      <Card className="space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck aria-hidden className="size-5 text-brand-700 dark:text-brand-500" />
          <CardTitle className="flex-1">{t('selfAudit.checks')}</CardTitle>
          {audit.data && (
            <span className="text-xs text-fg-muted" dir="ltr">
              v{audit.data.version}
            </span>
          )}
        </div>
        <ul className="divide-y divide-border">
          {audit.data?.checks.map((c) => {
            const Icon = ICON[c.status];
            return (
              <li
                key={c.key}
                className="flex items-start gap-3 py-3"
                data-check={c.key}
                data-status={c.status}
              >
                <Icon aria-hidden className={`mt-0.5 size-5 shrink-0 ${TONE[c.status]}`} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{t(`selfAudit.check.${c.key}.title`)}</p>
                  <p className="text-sm text-fg-muted">
                    {t(`selfAudit.check.${c.key}.${c.status}`, c.values)}
                  </p>
                </div>
                <span className="sr-only">{t(`selfAudit.status.${c.status}`)}</span>
              </li>
            );
          })}
        </ul>
      </Card>

      <Card className="space-y-3">
        <CardTitle>{t('selfAudit.backups')}</CardTitle>
        {b && !b.configured && (
          <CardDescription>
            {t(b.dialect === 'pg' ? 'selfAudit.backupsPg' : 'selfAudit.backupsOff')}
          </CardDescription>
        )}
        {b?.configured && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => void act('/admin/backups/run')}>
              <PlayCircle aria-hidden className="size-4 rtl:-scale-x-100" />
              {t('selfAudit.runBackup')}
            </Button>
            <Button
              variant="secondary"
              disabled={!b.canTest}
              onClick={() => void act('/admin/backups/restore-test')}
            >
              {t('selfAudit.restoreTest')}
            </Button>
          </div>
        )}
        {b && b.backups.length > 0 && (
          <ul className="divide-y divide-border text-sm">
            {b.backups.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-3 py-2" data-backup={x.status}>
                <span className="flex-1 font-mono text-xs" dir="ltr">
                  {x.target}
                </span>
                <span>{fmt.dateTime(x.startedAt)}</span>
                {x.size !== null && (
                  <span className="text-fg-muted">
                    {t('selfAudit.size', { kb: Math.ceil(x.size / 1024) })}
                  </span>
                )}
                <span className={x.status === 'failed' ? 'text-danger' : ''}>
                  {t(`selfAudit.backupStatus.${x.status}`)}
                </span>
                {x.restoreResult && (
                  <span className={x.restoreResult === 'ok' ? 'text-ok' : 'text-danger'}>
                    {x.restoreResult === 'ok'
                      ? t('selfAudit.restoreOk')
                      : t('selfAudit.restoreFailed', { code: x.restoreResult })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
