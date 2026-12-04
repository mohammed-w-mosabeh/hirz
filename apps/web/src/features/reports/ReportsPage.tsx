import { useQuery } from '@tanstack/react-query';
import { FileText, KeyRound, Printer } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  PILLARS,
  type Account,
  type AccountList,
  type DrillList,
  type Finding,
  type FindingList,
  type HouseholdState,
  type IdentityList,
  type Score,
  type ScoreHistory,
  type SecurityKey,
  type SecurityKeyList,
  type Week,
} from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { useMe } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Button } from '../../components/ui/button.tsx';
import { FindingTitle } from '../findings/FindingText.tsx';
import { BrandHeader } from '../msp/BrandHeader.tsx';

/**
 * Printable posture report and emergency kit (PLAN §2.12, ADR 0026). Built in the browser from the
 * normal APIs; "Save as PDF" is the browser's print dialog, so nothing new is generated on the server.
 */
export function ReportsPage() {
  const { t } = useTranslation();
  const [view, setView] = useState<'report' | 'kit'>('report');
  return (
    <div className="space-y-6">
      <div className="space-y-3 print:hidden">
        <h1 className="text-2xl font-semibold">{t('reports.title')}</h1>
        <p className="text-fg-muted">{t('reports.intro')}</p>
        <div className="flex flex-wrap gap-2" role="tablist">
          <Button
            role="tab"
            aria-selected={view === 'report'}
            variant={view === 'report' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setView('report')}
          >
            <FileText aria-hidden className="size-4" />
            {t('reports.report.tab')}
          </Button>
          <Button
            role="tab"
            aria-selected={view === 'kit'}
            variant={view === 'kit' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setView('kit')}
          >
            <KeyRound aria-hidden className="size-4" />
            {t('reports.kit.tab')}
          </Button>
          <Button size="sm" variant="ghost" className="ms-auto" onClick={() => window.print()}>
            <Printer aria-hidden className="size-4" />
            {t('reports.print')}
          </Button>
        </div>
        <p className="text-xs text-fg-muted">{t('reports.printHelp')}</p>
      </div>
      {view === 'report' ? <PostureReport /> : <EmergencyKit />}
    </div>
  );
}

function Sheet({ title, children }: { title: string; children: React.ReactNode }) {
  const { t } = useTranslation();
  const me = useMe();
  const fmt = useFormat();
  return (
    <article
      className="space-y-6 rounded-xl border border-border bg-surface p-6 print:border-0 print:p-0"
      data-sheet
    >
      <BrandHeader />
      <header className="border-b border-border pb-3">
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="text-sm text-fg-muted">
          {t('reports.for', { name: me.data?.user.displayName ?? '', date: fmt.date(Date.now()) })}
        </p>
      </header>
      {children}
    </article>
  );
}

const section = 'space-y-2 break-inside-avoid';

function PostureReport() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const score = useQuery({ queryKey: ['report', 'score'], queryFn: () => api.get<Score>('/score') });
  const history = useQuery({
    queryKey: ['report', 'history'],
    queryFn: () => api.get<ScoreHistory>('/score/history?days=90'),
  });
  const findings = useQuery({
    queryKey: ['report', 'findings'],
    queryFn: () => api.get<FindingList>('/findings'),
  });
  const week = useQuery({ queryKey: ['report', 'week'], queryFn: () => api.get<Week>('/tasks/week') });
  const household = useQuery({
    queryKey: ['report', 'household'],
    queryFn: () => api.get<HouseholdState>('/household'),
  });
  const error = score.error ?? findings.error ?? week.error;
  if (error) return <ErrorMessage error={error} />;
  const s = score.data;
  const open = (findings.data?.findings ?? []).filter((f) => f.status === 'open');
  const points = (history.data?.points ?? []).filter((p) => p.total !== null);
  const first = points[0];
  const last = points.at(-1);
  const hh = household.data?.household;
  return (
    <Sheet title={t('reports.report.title')}>
      {s && (
        <section className={section} data-report-score>
          <h3 className="font-medium">{t('reports.report.score')}</h3>
          <p className="text-3xl font-semibold">
            {s.total === null ? '–' : Math.round(s.total)}
            <span className="text-base font-normal text-fg-muted"> / 100</span>
          </p>
          <p className="text-sm text-fg-muted">
            {t('reports.report.coverage', { coverage: Math.round(s.coverage) })}
            {first && last && first.date !== last.date && (
              <>
                {' · '}
                {t('reports.report.trend', {
                  from: Math.round(first.total!),
                  to: Math.round(last.total!),
                  date: fmt.date(Date.parse(first.date)),
                })}
              </>
            )}
          </p>
          <table className="w-full text-sm">
            <tbody>
              {PILLARS.map((p) => {
                const ps = s.pillars.find((x) => x.pillar === p);
                return (
                  <tr key={p} className="border-b border-border">
                    <td className="py-1">{t(`score.pillar.${p}`)}</td>
                    <td className="py-1 text-end tabular-nums">
                      {ps?.score === null || ps?.score === undefined
                        ? t('reports.report.noData')
                        : Math.round(ps.score)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
      {week.data && week.data.tasks.length > 0 && (
        <section className={section}>
          <h3 className="font-medium">{t('reports.report.week')}</h3>
          <ol className="list-decimal space-y-1 ps-6 text-sm">
            {week.data.tasks.map((task) => (
              <li key={task.id}>
                <FindingTitle f={task.finding} />{' '}
                <span className="text-fg-muted">
                  ({t(`reports.report.taskStatus.${task.status}`)},{' '}
                  {t('reports.report.minutes', { n: task.effortMinutes })})
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
      <section className={section} data-report-findings>
        <h3 className="font-medium">{t('reports.report.findings', { count: open.length })}</h3>
        {open.length === 0 ? (
          <p className="text-sm text-ok">{t('reports.report.noFindings')}</p>
        ) : (
          PILLARS.map((p) => {
            const inPillar = open
              .filter((f) => f.pillar === p)
              .sort((a: Finding, b: Finding) => b.severity - a.severity);
            if (!inPillar.length) return null;
            return (
              <div key={p} className="break-inside-avoid">
                <h4 className="mt-2 text-sm font-medium">{t(`score.pillar.${p}`)}</h4>
                <ul className="list-disc space-y-0.5 ps-6 text-sm">
                  {inPillar.map((f) => (
                    <li key={f.id}>
                      <FindingTitle f={f} />
                    </li>
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </section>
      {hh && hh.myRole === 'admin' && (
        <section className={section} data-report-household>
          <h3 className="font-medium">{t('reports.report.household', { name: hh.name })}</h3>
          <p className="text-sm text-fg-muted">
            {t('reports.report.householdScore', {
              score: hh.score.total === null ? '–' : Math.round(hh.score.total),
              coverage: Math.round(hh.score.coverage),
            })}
          </p>
          <table className="w-full text-sm">
            <tbody>
              {hh.members.map((m) => (
                <tr key={m.userId} className="border-b border-border">
                  <td className="py-1">{m.displayName}</td>
                  <td className="py-1 text-fg-muted">{t(`family.role.${m.role}`)}</td>
                  <td className="py-1 text-end tabular-nums">
                    {m.score === null ? '–' : Math.round(m.score)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <p className="text-xs text-fg-muted">{t('reports.report.footer')}</p>
    </Sheet>
  );
}

function EmergencyKit() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const accounts = useQuery({
    queryKey: ['report', 'accounts'],
    queryFn: () => api.get<AccountList>('/accounts'),
  });
  const keysQ = useQuery({
    queryKey: ['report', 'keys'],
    queryFn: () => api.get<SecurityKeyList>('/security-keys'),
  });
  const ids = useQuery({
    queryKey: ['report', 'identities'],
    queryFn: () => api.get<IdentityList>('/identities'),
  });
  const drills = useQuery({ queryKey: ['report', 'drills'], queryFn: () => api.get<DrillList>('/drills') });
  const error = accounts.error ?? keysQ.error ?? ids.error;
  if (error) return <ErrorMessage error={error} />;
  const crit = (accounts.data?.accounts ?? []).filter((a) => a.tier === 'critical' && a.status === 'active');
  const keys = keysQ.data?.keys ?? [];
  const identity = (id: string | null) => (id ? ids.data?.identities.find((i) => i.id === id) : undefined);
  const lastDrill = (a: Account) =>
    (drills.data?.history ?? []).find((d) => d.accountId === a.id && d.completedAt !== null);
  return (
    <Sheet title={t('reports.kit.title')}>
      <p className="rounded-lg bg-surface-muted p-3 text-sm print:border print:border-border">
        {t('reports.kit.warning')}
      </p>
      <section className={section} data-kit-keys>
        <h3 className="font-medium">{t('reports.kit.keys')}</h3>
        {keys.length === 0 ? (
          <p className="text-sm text-fg-muted">{t('reports.kit.noKeys')}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-start text-fg-muted">
                <th className="py-1 text-start font-normal">{t('reports.kit.key')}</th>
                <th className="py-1 text-start font-normal">{t('reports.kit.location')}</th>
                <th className="py-1 text-end font-normal">{t('reports.kit.accounts')}</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((k: SecurityKey) => (
                <tr key={k.id} className="border-b border-border">
                  <td className="py-1">
                    {k.label}
                    {k.model && <span className="text-fg-muted"> · {k.model}</span>}
                  </td>
                  <td className="py-1">{k.location || t('reports.kit.unknownLocation')}</td>
                  <td className="py-1 text-end tabular-nums">{k.accountIds.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="space-y-4" data-kit-accounts>
        <h3 className="font-medium">{t('reports.kit.critical', { count: crit.length })}</h3>
        {crit.length === 0 && <p className="text-sm text-fg-muted">{t('reports.kit.noCritical')}</p>}
        {crit.map((a) => {
          const accKeys = keys.filter((k) => a.keyIds.includes(k.id));
          const email = identity(a.recovery.emailIdentityId);
          const phone = identity(a.recovery.phoneIdentityId);
          const drill = lastDrill(a);
          const steps: string[] = [];
          const recoveryUrl = a.site.twofa?.recovery;
          steps.push(
            recoveryUrl
              ? t('reports.kit.step.page', { url: recoveryUrl })
              : t('reports.kit.step.pageGeneric', { site: a.domain }),
          );
          if (accKeys.length)
            steps.push(
              t('reports.kit.step.key', {
                keys: accKeys
                  .map((k) => `${k.label} (${k.location || t('reports.kit.unknownLocation')})`)
                  .join(', '),
              }),
            );
          if (a.recovery.codesStored)
            steps.push(
              t('reports.kit.step.codes', { location: a.codesLocation || t('reports.kit.unknownLocation') }),
            );
          if (email) steps.push(t('reports.kit.step.email', { value: email.value }));
          if (phone) steps.push(t('reports.kit.step.phone', { value: phone.value }));
          steps.push(t('reports.kit.step.support'));
          return (
            <div
              key={a.id}
              className="break-inside-avoid space-y-1 rounded-lg border border-border p-3"
              data-kit-account={a.domain}
            >
              <p className="font-medium">
                <span dir="ltr">{a.label}</span>
                {a.label !== a.domain && (
                  <span className="text-sm font-normal text-fg-muted" dir="ltr">
                    {' '}
                    · {a.domain}
                  </span>
                )}
              </p>
              <p className="text-xs text-fg-muted">
                {t('reports.kit.methods', {
                  methods: a.effectiveMethods.length
                    ? a.effectiveMethods.map((m) => t(`accounts.method.${m}`)).join(', ')
                    : t('reports.kit.none'),
                })}
                {drill?.completedAt &&
                  ` · ${t('reports.kit.drill', { date: fmt.date(drill.completedAt), status: t(`reports.kit.drillStatus.${drill.status}`) })}`}
              </p>
              <ol className="list-decimal space-y-0.5 ps-6 text-sm">
                {steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            </div>
          );
        })}
      </section>
      <p className="text-xs text-fg-muted">{t('reports.kit.footer')}</p>
    </Sheet>
  );
}
