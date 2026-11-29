import { useQuery } from '@tanstack/react-query';
import { CalendarCheck, Flame, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Task, Week } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { FindingBody, FindingTitle, useRefreshProgress } from '../findings/FindingText.tsx';

/** This week's plan (PLAN §2.4): ≤ 5 tasks with minutes and expected gain. */
export function WeekCard() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const refresh = useRefreshProgress();
  const [error, setError] = useState<unknown>(null);
  const week = useQuery({
    queryKey: keys.week,
    staleTime: 0, // facts change on other pages (imports, edits)
    queryFn: () => api.get<Week>('/tasks/week'),
  });
  const set = async (task: Task, status: Task['status']) => {
    setError(null);
    try {
      await api.patch(`/tasks/${task.id}`, { status });
      await refresh();
    } catch (e) {
      setError(e);
    }
  };
  const tasks = week.data?.tasks ?? [];
  const done = tasks.filter((x) => x.status === 'done').length;
  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <CalendarCheck aria-hidden className="size-5 text-brand-700 dark:text-brand-500" />
        <CardTitle className="flex-1">{t('dashboard.nextTitle')}</CardTitle>
        {week.data && (
          <span className="flex items-center gap-1 text-sm text-fg-muted" data-testid="streak">
            <Flame aria-hidden className="size-4" />
            {t('week.streak', { count: week.data.streak })}
          </span>
        )}
      </div>
      <ErrorMessage error={error ?? week.error} />
      {week.data && tasks.length === 0 && <CardDescription>{t('week.empty')}</CardDescription>}
      {tasks.length > 0 && (
        <p className="text-sm text-fg-muted">{t('week.progress', { done, total: tasks.length })}</p>
      )}
      <ol className="space-y-3">
        {tasks.map((task) => (
          <li
            key={task.id}
            className="rounded-xl border border-border p-3"
            data-task={task.finding.kind}
            data-status={task.status}
          >
            <div className="flex items-start gap-3">
              <input
                type="checkbox"
                className="mt-1 size-4 accent-brand-700"
                checked={task.status === 'done'}
                aria-label={t('week.markDone')}
                onChange={(e) => void set(task, e.target.checked ? 'done' : 'open')}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <p className={`font-medium ${task.status !== 'open' ? 'text-fg-muted line-through' : ''}`}>
                  <FindingTitle f={task.finding} />
                </p>
                <p className="text-xs text-fg-muted">
                  {t('week.minutes', { minutes: task.effortMinutes })}
                  {' · '}
                  {t('week.gain', { points: fmt.number(Math.round(task.riskReduction * 10) / 10) })}
                  {task.rolledOver && ` · ${t('week.rolledOver')}`}
                </p>
                {task.status === 'open' && (
                  <details>
                    <summary className="cursor-pointer text-sm">{t('week.how')}</summary>
                    <div className="mt-2">
                      <FindingBody f={task.finding} />
                    </div>
                  </details>
                )}
              </div>
              {task.status === 'open' ? (
                <Button variant="ghost" size="sm" onClick={() => void set(task, 'skipped')}>
                  {t('week.skip')}
                </Button>
              ) : (
                task.status === 'skipped' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void set(task, 'open')}
                    aria-label={t('week.undo')}
                  >
                    <Undo2 aria-hidden className="size-4 rtl:-scale-x-100" />
                  </Button>
                )
              )}
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}
