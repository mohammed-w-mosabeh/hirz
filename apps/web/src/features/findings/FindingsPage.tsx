import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PILLARS, type Finding, type FindingList } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardTitle } from '../../components/ui/card.tsx';
import { FindingBody, FindingTitle, useRefreshProgress } from './FindingText.tsx';

/** Every finding, grouped by pillar, with what / why / how to fix / mark as fixed (PLAN §12). */
export function FindingsPage() {
  const { t } = useTranslation();
  const refresh = useRefreshProgress();
  const [showClosed, setShowClosed] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({
    queryKey: keys.findings,
    staleTime: 0, // facts change on other pages (imports, edits)
    queryFn: () => api.get<FindingList>('/findings'),
  });
  const act = async (f: Finding, body: object) => {
    setError(null);
    try {
      await api.patch(`/findings/${f.id}`, body);
      await refresh();
    } catch (e) {
      setError(e);
    }
  };
  const all = q.data?.findings ?? [];
  const isOpen = (f: Finding) => f.status === 'open' || f.status === 'snoozed';
  const visible = all.filter((f) => showClosed || isOpen(f));
  const closed = all.length - all.filter(isOpen).length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('findings.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('findings.intro')}</p>
      </div>
      <ErrorMessage error={error ?? q.error} />
      {q.data && all.filter(isOpen).length === 0 && <Alert tone="ok">{t('findings.none')}</Alert>}
      {closed > 0 && (
        <Button variant="ghost" size="sm" onClick={() => setShowClosed(!showClosed)}>
          {t(showClosed ? 'findings.hideClosed' : 'findings.showClosed', { count: closed })}
        </Button>
      )}
      {PILLARS.map((p) => {
        const list = visible.filter((f) => f.pillar === p);
        if (list.length === 0) return null;
        return (
          <Card key={p} className="space-y-3">
            <CardTitle>{t(`score.pillar.${p}`)}</CardTitle>
            <ul className="divide-y divide-border">
              {list.map((f) => (
                <FindingRow key={f.id} f={f} onAct={(b) => void act(f, b)} />
              ))}
            </ul>
          </Card>
        );
      })}
    </div>
  );
}

function FindingRow({ f, onAct }: { f: Finding; onAct: (body: object) => void }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const open = f.status === 'open' || f.status === 'snoozed';
  return (
    <li className="space-y-2 py-3" data-finding={f.kind} data-status={f.status}>
      <div className="flex flex-wrap items-start gap-2">
        {open ? (
          <ShieldAlert
            aria-hidden
            className={`mt-0.5 size-4 ${f.tier === 'critical' ? 'text-danger' : 'text-warn'}`}
          />
        ) : (
          <CheckCircle2 aria-hidden className="mt-0.5 size-4 text-ok" />
        )}
        <p className="min-w-0 flex-1 font-medium">
          <FindingTitle f={f} />
        </p>
        {f.pointsLost > 0 && (
          <span className="text-xs tabular-nums text-danger">
            {t('score.pointsLost', { points: fmt.number(Math.round(f.pointsLost * 10) / 10) })}
          </span>
        )}
        <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs">
          {t(`findings.status.${f.status}`)}
        </span>
      </div>
      {open && <FindingBody f={f} />}
      {f.status === 'snoozed' && f.snoozedUntil && (
        <p className="text-xs text-fg-muted">
          {t('findings.snoozedUntil', { when: fmt.date(f.snoozedUntil) })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {open ? (
          <>
            <Button size="sm" onClick={() => onAct({ action: 'resolve' })}>
              {t('findings.markFixed')}
            </Button>
            {f.status === 'open' && (
              <Button variant="secondary" size="sm" onClick={() => onAct({ action: 'snooze', days: 30 })}>
                {t('findings.snooze')}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => onAct({ action: 'ignore' })}>
              {t('findings.ignore')}
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => onAct({ action: 'reopen' })}>
            {t('findings.reopen')}
          </Button>
        )}
      </div>
    </li>
  );
}
