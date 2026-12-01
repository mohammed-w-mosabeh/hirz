import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Box, CheckCircle2, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ServiceContainer, ServicesStatus } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';

/** Self-hosted services check, admins only (PLAN §2.6, ADR 0031). */
export function ServicesPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: keys.services, queryFn: () => api.get<ServicesStatus>('/admin/services') });
  const s = q.data;
  const scan = async () => {
    setError(null);
    setBusy(true);
    try {
      qc.setQueryData(keys.services, await api.post<ServicesStatus>('/admin/services/scan'));
      await qc.invalidateQueries({ queryKey: keys.findings });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('services.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('services.intro')}</p>
      </div>
      <ErrorMessage error={error ?? q.error} />
      {s && !s.configured && <Alert tone="info">{t('services.notConfigured')}</Alert>}
      {s?.configured && !s.enabled && (
        <Alert tone="warn">
          {t('services.disabled')}{' '}
          <Link to="/settings/privacy" className="underline">
            {t('nav.privacy')}
          </Link>
        </Alert>
      )}
      {s?.enabled && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Button onClick={() => void scan()} disabled={busy}>
            <RefreshCw aria-hidden className={`size-4 ${busy ? 'animate-spin' : ''}`} />
            {t('services.scan')}
          </Button>
          <span className="text-fg-muted">
            {s.checkedAt ? t('services.checkedAt', { date: fmt.dateTime(s.checkedAt) }) : t('services.never')}
            {s.dockerVersion && ` · ${t('services.dockerVersion', { version: s.dockerVersion })}`}
          </span>
        </div>
      )}
      {s?.error && <Alert tone="danger">{t(`services.errors.${s.error}`, { defaultValue: s.error })}</Alert>}
      {s?.enabled && s.checkedAt && s.containers.length === 0 && !s.error && (
        <Alert tone="info">{t('services.empty')}</Alert>
      )}
      {s?.containers.map((c) => (
        <ContainerCard key={c.name} c={c} />
      ))}
    </div>
  );
}

function ContainerCard({ c }: { c: ServiceContainer }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const all = (ip: string) => ip === '' || ip === '0.0.0.0' || ip === '::';
  return (
    <Card className="space-y-2" data-container={c.name}>
      <div className="flex flex-wrap items-start gap-3">
        <Box aria-hidden className="mt-1 size-5 text-fg-muted" />
        <div className="min-w-0 flex-1">
          <CardTitle dir="ltr" className="text-start">
            {c.name}
          </CardTitle>
          <CardDescription dir="ltr" className="break-all text-start">
            {c.image}
          </CardDescription>
        </div>
      </div>
      {c.issues.length ? (
        <ul className="flex flex-wrap gap-2">
          {c.issues.map((i) => (
            <li key={i} className="rounded-full bg-danger-bg px-2 py-0.5 text-xs text-danger" data-issue={i}>
              {t(`services.issue.${i}`)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="flex items-center gap-1 text-xs text-ok">
          <CheckCircle2 aria-hidden className="size-4" />
          {t('services.noIssues')}
        </p>
      )}
      <p className="text-xs text-fg-muted">
        {c.ports.map((p) => (
          <span key={`${p.ip}:${p.hostPort}/${p.proto}`} dir="ltr" className="me-3 inline-block">
            {t('services.port', {
              ip: all(p.ip) ? t('services.allInterfaces') : p.ip,
              host: p.hostPort,
              container: `${p.containerPort}/${p.proto}`,
            })}
          </span>
        ))}
        {c.imageCreatedAt && <span>{t('services.imageAge', { date: fmt.date(c.imageCreatedAt) })}</span>}
      </p>
    </Card>
  );
}
