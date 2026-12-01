import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Pillar, ProfileView } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Button } from '../../components/ui/button.tsx';

const STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];

/** Custom profile: the user's own pillar multipliers on top of the base profile (ADR 0037). */
export function CustomProfile() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({ queryKey: keys.profile, queryFn: () => api.get<ProfileView>('/profile') });
  const run = async (fn: () => Promise<ProfileView>) => {
    setError(null);
    try {
      qc.setQueryData(keys.profile, await fn());
      await Promise.all(
        [keys.checklist, keys.score, keys.findings, keys.week].map((k) =>
          qc.invalidateQueries({ queryKey: k }),
        ),
      );
    } catch (e) {
      setError(e);
    }
  };
  const setPillar = (pillar: Pillar, value: number | null) =>
    run(() => api.put<ProfileView>('/profile/pillars', { pillars: { [pillar]: value } }));
  const v = q.data;
  if (!v) return <ErrorMessage error={q.error} />;
  return (
    <details className="group" open={v.customized} data-testid="custom-profile">
      <summary className="cursor-pointer text-sm font-medium">
        {t('profiles.custom.title')}
        {v.customized && (
          <span className="ms-2 rounded-full bg-brand-50 px-2 py-0.5 text-xs text-brand-800 dark:bg-brand-800/30 dark:text-brand-500">
            {t('profiles.custom.badge')}
          </span>
        )}
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-xs text-fg-muted">{t('profiles.custom.help')}</p>
        <table className="w-full text-sm">
          <thead className="text-start text-xs text-fg-muted">
            <tr>
              <th className="py-1 text-start font-normal">{t('profiles.custom.pillar')}</th>
              <th className="py-1 text-start font-normal">{t('profiles.custom.multiplier')}</th>
              <th className="py-1 text-end font-normal">{t('profiles.custom.share')}</th>
            </tr>
          </thead>
          <tbody>
            {v.pillars.map((p) => (
              <tr key={p.pillar} data-pillar={p.pillar} className="border-t border-border">
                <td className="py-1.5">{t(`score.pillar.${p.pillar}`)}</td>
                <td className="py-1.5">
                  <select
                    className="rounded-md border border-border bg-bg px-2 py-1"
                    aria-label={t('profiles.custom.multiplierFor', { pillar: t(`score.pillar.${p.pillar}`) })}
                    value={String(p.multiplier)}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      void setPillar(p.pillar, n === p.defaultMultiplier ? null : n);
                    }}
                  >
                    {[...new Set([...STEPS, p.defaultMultiplier, p.multiplier])]
                      .sort((a, b) => a - b)
                      .map((s) => (
                        <option key={s} value={String(s)}>
                          ×{fmt.number(s)}
                          {s === p.defaultMultiplier ? ` (${t('profiles.custom.default')})` : ''}
                        </option>
                      ))}
                  </select>
                </td>
                <td className="py-1.5 text-end tabular-nums">{fmt.number(p.weight)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
        {v.itemOverrides > 0 && (
          <p className="text-xs text-fg-muted">{t('profiles.custom.items', { count: v.itemOverrides })}</p>
        )}
        {v.customized && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void run(() => api.del<ProfileView>('/profile/custom'))}
          >
            {t('profiles.custom.reset')}
          </Button>
        )}
        <ErrorMessage error={error} />
      </div>
    </details>
  );
}
