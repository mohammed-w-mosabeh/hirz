import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { MemberSummary } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { FindingTitle } from '../findings/FindingText.tsx';

/** What a household admin may see about one member (ADR 0019). */
export function MemberSummaryPanel({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const f = useFormat();
  const q = useQuery({
    queryKey: ['household-member', userId],
    queryFn: () => api.get<MemberSummary>(`/household/members/${userId}/summary`),
  });
  if (q.isError) return <ErrorMessage error={q.error} />;
  const s = q.data;
  if (!s) return <p className="mt-3 text-sm text-fg-muted">{t('common.loading')}</p>;

  return (
    <div className="mt-3 space-y-4 rounded-xl border border-border p-4 text-sm" data-testid="member-summary">
      <Alert tone="info">{t(s.detailed ? 'family.summary.detailed' : 'family.summary.limited')}</Alert>
      <section>
        <h3 className="font-medium">{t('family.summary.pillars')}</h3>
        <ul className="mt-2 grid gap-1 sm:grid-cols-2">
          {s.score.pillars
            .filter((p) => p.score !== null)
            .map((p) => (
              <li key={p.pillar} className="flex justify-between gap-2">
                <span>{t(`score.pillar.${p.pillar}`)}</span>
                <span>{f.number(Math.round(p.score!))}</span>
              </li>
            ))}
        </ul>
      </section>
      <section>
        <h3 className="font-medium">{t('family.summary.counts')}</h3>
        {s.counts.length === 0 ? (
          <p className="text-fg-muted">{t('findings.none')}</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {s.counts.map((c) => (
              <li key={`${c.kind}-${c.severity}`} className="flex justify-between gap-2">
                <span>{t(`findings.kind.${c.kind}.short`)}</span>
                <span>{f.number(c.count)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className="font-medium">{t('family.summary.week')}</h3>
        {s.tasks.length === 0 ? (
          <p className="text-fg-muted">{t('family.summary.noTasks')}</p>
        ) : s.week ? (
          <ul className="mt-2 space-y-1">
            {s.week.map((task) => (
              <li key={task.id}>
                <FindingTitle f={task.finding} /> · {t(`family.summary.task.${task.status}`)}
              </li>
            ))}
          </ul>
        ) : (
          <ul className="mt-2 space-y-1">
            {s.tasks.map((task, i) => (
              <li key={i}>
                {t(`findings.kind.${task.kind}.short`)} · {t(`family.summary.task.${task.status}`)}
              </li>
            ))}
          </ul>
        )}
      </section>
      {s.findings && (
        <section>
          <h3 className="font-medium">{t('family.summary.findings')}</h3>
          <ul className="mt-2 space-y-1">
            {s.findings.slice(0, 25).map((x) => (
              <li key={x.id}>
                <FindingTitle f={x} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
