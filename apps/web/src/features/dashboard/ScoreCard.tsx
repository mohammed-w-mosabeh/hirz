import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Gauge } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { FindingList, ScoreExplain } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { FindingTitle } from '../findings/FindingText.tsx';

const tone = (s: number) => (s >= 80 ? 'text-ok' : s >= 50 ? 'text-warn' : 'text-danger');

/** Score ring (SVG attributes only: no inline styles under the CSP). */
function Ring({ value }: { value: number | null }) {
  const fmt = useFormat();
  const r = 42;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 100 100" className="size-28 shrink-0 -rotate-90" aria-hidden>
      <circle cx="50" cy="50" r={r} fill="none" strokeWidth="10" className="stroke-border" />
      {value !== null && (
        <circle
          cx="50"
          cy="50"
          r={r}
          fill="none"
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${(c * value) / 100} ${c}`}
          className={`stroke-current ${tone(value)}`}
        />
      )}
      <text
        x="50"
        y="50"
        textAnchor="middle"
        dominantBaseline="central"
        className="fill-fg text-2xl font-semibold"
        transform="rotate(90 50 50)"
      >
        {value === null ? '—' : fmt.number(Math.round(value))}
      </text>
    </svg>
  );
}

export function ScoreCard() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const ex = useQuery({
    queryKey: keys.score,
    staleTime: 0, // facts change on other pages (imports, edits)
    queryFn: () => api.get<ScoreExplain>('/score/explain'),
  });
  const findings = useQuery({
    queryKey: keys.findings,
    staleTime: 0, // facts change on other pages (imports, edits)
    queryFn: () => api.get<FindingList>('/findings'),
  });
  const s = ex.data;
  const byId = new Map(findings.data?.findings.map((f) => [f.id, f]));
  const pillars = s?.pillars.filter((p) => p.score !== null) ?? [];
  return (
    <Card className="space-y-4">
      <div className="flex items-center gap-2">
        <Gauge aria-hidden className="size-5 text-brand-700 dark:text-brand-500" />
        <CardTitle>{t('dashboard.scoreTitle')}</CardTitle>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Ring value={s?.total ?? null} />
        <div className="space-y-1">
          {s?.total != null ? (
            <>
              <p className="text-sm" data-testid="score-total">
                {t('score.outOf', { score: Math.round(s.total) })}
              </p>
              <p className="text-sm text-fg-muted">{t('dashboard.coverage', { value: s.coverage / 100 })}</p>
              <p className="text-xs text-fg-muted">{t(`score.profile.${s.profile}`)}</p>
            </>
          ) : (
            <CardDescription>{t('dashboard.scoreEmpty')}</CardDescription>
          )}
        </div>
      </div>
      {pillars.length > 0 && (
        <ul className="space-y-2">
          {pillars.map((p) => (
            <li key={p.pillar} className="grid grid-cols-[8rem_1fr_2.5rem] items-center gap-2 text-sm">
              <span>{t(`score.pillar.${p.pillar}`)}</span>
              <svg
                viewBox="0 0 100 6"
                preserveAspectRatio="none"
                className="h-2 w-full rtl:-scale-x-100"
                aria-hidden
              >
                <rect width="100" height="6" rx="3" className="fill-surface-muted" />
                <rect width={p.score!} height="6" rx="3" className={`fill-current ${tone(p.score!)}`} />
              </svg>
              <span className="text-end tabular-nums">{fmt.number(Math.round(p.score!))}</span>
            </li>
          ))}
        </ul>
      )}
      {s && s.contributions.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">{t('score.why')}</summary>
          <p className="mt-2 text-fg-muted">{t('score.whyIntro')}</p>
          <ol className="mt-2 space-y-1">
            {s.contributions.slice(0, 8).map((c) => {
              const f = byId.get(c.findingId);
              return (
                <li key={c.findingId} className="flex gap-2">
                  <span className="min-w-0 flex-1">
                    {f ? <FindingTitle f={f} /> : t(`findings.kind.${c.kind}.short`)}
                  </span>
                  <span className="shrink-0 tabular-nums text-danger">
                    {t('score.pointsLost', { points: fmt.number(Math.round(c.pointsLost * 10) / 10) })}
                  </span>
                </li>
              );
            })}
          </ol>
          <Link to="/findings" className="mt-2 inline-block font-medium underline">
            {t('findings.seeAll')}
          </Link>
        </details>
      )}
    </Card>
  );
}
