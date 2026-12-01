import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CheckCircle2, Circle, Lock, Route } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Program, ProgramList, ProgramStep } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';

/** Where each step is done in the app. */
const STEP_PAGE: Record<string, string> = {
  'check:email_account_critical': '/accounts',
  'check:connected_apps_reviewed': '/connected-apps',
  'check:drill_done': '/accounts',
  'check:household_created': '/family',
  'check:household_members': '/family',
  'check:device_added': '/devices',
  'check:broker_request': '/brokers',
  'check:username_added': '/identities',
  'check:domain_added': '/domains',
  'manual:pm_choose': '/passwords',
  'manual:pm_browser_cleanup': '/passwords',
  'manual:pm_emergency_kit': '/reports',
  'manual:family_assist': '/family',
};

/** Guided programs (PLAN §2.5, ADR 0035). */
export function ProgramsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({ queryKey: keys.programs, queryFn: () => api.get<ProgramList>('/programs') });
  const call = async (fn: () => Promise<ProgramList>) => {
    setError(null);
    try {
      qc.setQueryData(keys.programs, await fn());
    } catch (e) {
      setError(e);
    }
  };
  // Running programs first, then the rest, finished last.
  const order = (p: Program) => (p.enrollment ? (p.enrollment.completedAt ? 2 : 0) : 1);
  const programs = [...(q.data?.programs ?? [])].sort((a, b) => order(a) - order(b));
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('programs.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('programs.intro')}</p>
      </div>
      <ErrorMessage error={error ?? q.error} />
      {programs.map((p) => (
        <ProgramCard key={p.key} p={p} call={call} />
      ))}
    </div>
  );
}

function ProgramCard({ p, call }: { p: Program; call: (fn: () => Promise<ProgramList>) => Promise<void> }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const e = p.enrollment;
  const done = p.steps.filter((s) => s.done).length;
  const byWeek = Array.from({ length: p.weeks }, (_, w) => p.steps.filter((s) => s.week === w));
  return (
    <Card className="space-y-4" data-program={p.key}>
      <div className="flex flex-wrap items-start gap-3">
        <Route aria-hidden className="mt-1 size-5 text-brand-700 dark:text-brand-500" />
        <div className="min-w-0 flex-1">
          <CardTitle>{t(`programs.${p.key}.title`)}</CardTitle>
          <CardDescription>{t(`programs.${p.key}.summary`)}</CardDescription>
          <p className="mt-1 text-xs text-fg-muted">
            {t('programs.weeks', { count: p.weeks })} · {t('programs.minutes', { minutes: p.minutes })}
            {e && ` · ${t('programs.progress', { done, total: p.steps.length })}`}
          </p>
        </div>
        {!e ? (
          <Button onClick={() => void call(() => api.post<ProgramList>(`/programs/${p.key}/enroll`))}>
            {t('programs.join')}
          </Button>
        ) : e.completedAt ? (
          <span className="rounded-full bg-ok-bg px-2 py-0.5 text-xs text-ok" data-completed>
            {t('programs.completed', { date: fmt.date(e.completedAt) })}
          </span>
        ) : (
          <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs text-brand-800 dark:bg-brand-800/30 dark:text-brand-500">
            {t('programs.active')}
          </span>
        )}
      </div>
      {e && (
        <>
          <progress
            className="h-2 w-full accent-ok"
            value={done}
            max={p.steps.length}
            aria-label={t('programs.progress', { done, total: p.steps.length })}
          />
          {byWeek.map((steps, w) => (
            <div key={w} className="space-y-1">
              {p.weeks > 1 && (
                <h3 className="text-sm font-medium">
                  {t('programs.week', { n: w + 1 })}
                  {!steps[0]!.open && (
                    <span className="ms-2 text-xs font-normal text-fg-muted">
                      {t('programs.opensLater', { n: w + 1 })}
                    </span>
                  )}
                </h3>
              )}
              <ul className="space-y-1">
                {steps.map((s) => (
                  <StepRow key={s.id} p={p} s={s} call={call} />
                ))}
              </ul>
            </div>
          ))}
          {!e.completedAt && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void call(() => api.del<ProgramList>(`/programs/${p.key}`))}
            >
              {t('programs.leave')}
            </Button>
          )}
        </>
      )}
    </Card>
  );
}

function StepRow({
  p,
  s,
  call,
}: {
  p: Program;
  s: ProgramStep;
  call: (fn: () => Promise<ProgramList>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const title =
    s.kind === 'checklist' ? t(`checklist.items.${s.ref}.title`) : t(`programs.steps.${s.ref}.title`);
  const details =
    s.kind === 'checklist' ? t(`checklist.items.${s.ref}.details`) : t(`programs.steps.${s.ref}.details`);
  const page = s.kind === 'checklist' ? '/checklist' : STEP_PAGE[s.id];
  const Icon = s.done ? CheckCircle2 : s.open ? Circle : Lock;
  return (
    <li
      className={`flex items-start gap-2 text-sm ${s.open ? '' : 'opacity-60'}`}
      data-step={s.id}
      data-done={s.done}
    >
      <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${s.done ? 'text-ok' : 'text-fg-muted'}`} />
      <div className="min-w-0 flex-1">
        <p className={s.done ? 'text-fg-muted line-through' : 'font-medium'}>{title}</p>
        {s.open && !s.done && <p className="text-xs text-fg-muted">{details}</p>}
      </div>
      {s.open && !s.done && (
        <div className="flex shrink-0 gap-2">
          {page && (
            <Link to={page} className="text-xs underline">
              {t('programs.go')}
            </Link>
          )}
          {s.kind === 'manual' ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void call(() => api.put<ProgramList>(`/programs/${p.key}/steps/${s.id}`, { done: true }))
              }
            >
              {t('programs.markDone')}
            </Button>
          ) : (
            <span className="text-xs text-fg-muted">{t('programs.auto')}</span>
          )}
        </div>
      )}
    </li>
  );
}
