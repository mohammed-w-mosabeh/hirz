import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Award, Lock } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AchievementList } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card } from '../../components/ui/card.tsx';

/** Achievements / badges, opt-out (PLAN §2.4, ADR 0036). */
export function AchievementsPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({
    queryKey: keys.achievements,
    queryFn: () => api.get<AchievementList>('/achievements'),
  });
  const toggle = async (enabled: boolean) => {
    setError(null);
    try {
      qc.setQueryData(
        keys.achievements,
        await api.put<AchievementList>('/achievements/settings', { enabled }),
      );
    } catch (e) {
      setError(e);
    }
  };
  const data = q.data;
  const earned = data?.achievements.filter((a) => a.earnedAt !== null).length ?? 0;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold">{t('achievements.title')}</h1>
          <p className="mt-1 text-fg-muted">{t('achievements.intro')}</p>
        </div>
        {data && (
          <Button variant="secondary" onClick={() => void toggle(!data.enabled)} data-toggle>
            {data.enabled ? t('achievements.turnOff') : t('achievements.turnOn')}
          </Button>
        )}
      </div>
      <ErrorMessage error={error ?? q.error} />
      {data && !data.enabled && <p className="text-sm text-fg-muted">{t('achievements.off')}</p>}
      {data?.enabled && (
        <>
          <p className="text-sm text-fg-muted">
            {t('achievements.count', { earned, total: data.achievements.length })}
          </p>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.achievements.map((a) => {
              const got = a.earnedAt !== null;
              const Icon = got ? Award : Lock;
              return (
                <li key={a.key} data-achievement={a.key} data-earned={got}>
                  <Card className={`flex h-full items-start gap-3 ${got ? '' : 'opacity-60'}`}>
                    <Icon
                      aria-hidden
                      className={`mt-0.5 size-6 shrink-0 ${got ? 'text-brand-700 dark:text-brand-500' : 'text-fg-muted'}`}
                    />
                    <div className="min-w-0">
                      <p className="font-medium">{t(`achievements.items.${a.key}.title`)}</p>
                      <p className="text-xs text-fg-muted">{t(`achievements.items.${a.key}.how`)}</p>
                      {got && (
                        <p className="mt-1 text-xs text-ok">
                          {t('achievements.earned', { date: fmt.date(a.earnedAt!) })}
                        </p>
                      )}
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
