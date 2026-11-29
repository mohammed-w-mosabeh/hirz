import { useQuery } from '@tanstack/react-query';
import { Activity as ActivityIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Activity, ScoreHistory } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { Card, CardTitle } from '../../components/ui/card.tsx';

const LEVELS = ['fill-surface-muted', 'fill-brand-100', 'fill-brand-500', 'fill-brand-600', 'fill-brand-800'];
const level = (n: number) => (n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4);

/** Year heatmap (PLAN §2.4): columns are weeks, rows Monday→Sunday. Mirrors in RTL. */
function Heatmap({ days }: { days: Activity['days'] }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  if (days.length === 0) return null;
  // Pad the start so the first column begins on a Monday.
  const firstDow = (new Date(`${days[0]!.date}T00:00:00Z`).getUTCDay() + 6) % 7;
  const cells = [...Array<null>(firstDow).fill(null), ...days];
  const weeks = Math.ceil(cells.length / 7);
  const total = days.reduce((a, d) => a + d.count, 0);
  return (
    <figure className="space-y-2">
      <svg
        viewBox={`0 0 ${weeks * 12} ${7 * 12}`}
        className="w-full rtl:-scale-x-100"
        role="img"
        aria-label={t('progress.heatmapLabel', { count: total })}
      >
        {cells.map((d, i) =>
          d ? (
            <rect
              key={d.date}
              x={Math.floor(i / 7) * 12}
              y={(i % 7) * 12}
              width="10"
              height="10"
              rx="2"
              className={LEVELS[level(d.count)]}
            >
              <title>{`${fmt.date(Date.parse(`${d.date}T12:00:00Z`))}: ${t('progress.actions', { count: d.count })}`}</title>
            </rect>
          ) : null,
        )}
      </svg>
      <figcaption className="text-xs text-fg-muted">
        {t('progress.heatmapLabel', { count: total })}
      </figcaption>
    </figure>
  );
}

/** Score history sparkline (last 90 days with data). */
function History({ points }: { points: ScoreHistory['points'] }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const pts = points.filter((p) => p.total !== null).slice(-90);
  if (pts.length < 2) return <p className="text-sm text-fg-muted">{t('progress.historyEmpty')}</p>;
  const x = (i: number) => (i / (pts.length - 1)) * 300;
  const y = (v: number) => 60 - (v / 100) * 56 - 2;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.total!).toFixed(1)}`).join(' ');
  const first = pts[0]!.total!;
  const last = pts.at(-1)!.total!;
  return (
    <figure className="space-y-1">
      <svg
        viewBox="0 0 300 60"
        className="h-16 w-full rtl:-scale-x-100"
        role="img"
        aria-label={t('progress.historyLabel', {
          from: fmt.number(Math.round(first)),
          to: fmt.number(Math.round(last)),
        })}
      >
        <path d={d} fill="none" strokeWidth="2" className="stroke-brand-600" />
      </svg>
      <figcaption className="text-xs text-fg-muted">
        {t('progress.historyLabel', {
          from: fmt.number(Math.round(first)),
          to: fmt.number(Math.round(last)),
        })}
      </figcaption>
    </figure>
  );
}

export function ProgressCard() {
  const { t } = useTranslation();
  const activity = useQuery({
    queryKey: keys.activity,
    staleTime: 0, // facts change on other pages (imports, edits)

    queryFn: () => api.get<Activity>('/activity?days=365'),
  });
  const history = useQuery({
    queryKey: keys.history,
    staleTime: 0, // facts change on other pages (imports, edits)

    queryFn: () => api.get<ScoreHistory>('/score/history?days=365'),
  });
  return (
    <Card className="space-y-4">
      <div className="flex items-center gap-2">
        <ActivityIcon aria-hidden className="size-5 text-brand-700 dark:text-brand-500" />
        <CardTitle>{t('progress.title')}</CardTitle>
      </div>
      {history.data && <History points={history.data.points} />}
      {activity.data && <Heatmap days={activity.data.days} />}
    </Card>
  );
}
