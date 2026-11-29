import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { JobList } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card } from '../../components/ui/card.tsx';

/** Admin → Jobs (ADR 0010): queue state, dead letters and retry. */
export function JobsPage() {
  const { t, i18n } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState(false);
  const q = useQuery({
    queryKey: keys.jobs,
    queryFn: () => api.get<JobList>('/admin/jobs'),
    refetchInterval: 10_000,
  });
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: keys.jobs });
    } catch (e) {
      setError(e);
    }
  };
  const kind = (k: string) => (i18n.exists(`jobs.kind.${k}`) ? t(`jobs.kind.${k}`) : k);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1">
          <h1 className="text-2xl font-semibold">{t('jobs.title')}</h1>
          <p className="mt-1 text-sm text-fg-muted">{t('jobs.intro')}</p>
        </div>
        <Button
          variant="secondary"
          onClick={() =>
            void act(async () => {
              await api.post('/admin/breach-catalog/sync');
              setNotice(true);
            })
          }
        >
          <RefreshCw aria-hidden className="size-4" />
          {t('jobs.syncCatalog')}
        </Button>
        <Button
          variant="secondary"
          onClick={() =>
            void act(async () => {
              await api.post('/admin/datasets/sync');
              setNotice(true);
            })
          }
        >
          <RefreshCw aria-hidden className="size-4" />
          {t('jobs.syncDatasets')}
        </Button>
      </div>
      {notice && <Alert tone="ok">{t('jobs.syncQueued')}</Alert>}
      <ErrorMessage error={error ?? q.error} />
      <Card className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-surface-muted text-fg-muted">
            <tr>
              <th scope="col" className="px-4 py-2 text-start font-medium">
                {t('jobs.kindLabel')}
              </th>
              <th scope="col" className="px-4 py-2 text-start font-medium">
                {t('jobs.statusLabel')}
              </th>
              <th scope="col" className="px-4 py-2 text-start font-medium">
                {t('jobs.when')}
              </th>
              <th scope="col" className="px-4 py-2 text-start font-medium">
                {t('jobs.lastError')}
              </th>
              <th scope="col" className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {q.data?.jobs.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-fg-muted">
                  {t('jobs.none')}
                </td>
              </tr>
            )}
            {q.data?.jobs.map((j) => (
              <tr key={j.id} data-status={j.status}>
                <td className="px-4 py-2">{kind(j.kind)}</td>
                <td className={`px-4 py-2 ${j.status === 'dead' ? 'text-danger' : ''}`}>
                  {t(`jobs.status.${j.status}`)}{' '}
                  {j.attempts > 0 && `(${fmt.number(j.attempts)}/${fmt.number(j.maxAttempts)})`}
                </td>
                <td className="px-4 py-2 whitespace-nowrap">{fmt.dateTime(j.finishedAt ?? j.runAt)}</td>
                <td className="px-4 py-2 font-mono text-xs" dir="ltr">
                  {j.lastError ?? ''}
                </td>
                <td className="px-4 py-2 text-end">
                  {j.status === 'dead' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void act(() => api.post(`/admin/jobs/${j.id}/retry`))}
                    >
                      {t('jobs.retry')}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
