import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HibpDomainList } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';

/** Admin → Domain breaches: HIBP domain search for the operator's verified domains (ADR 0023). */
export function HibpDomainsPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [queued, setQueued] = useState<number | null>(null);
  const q = useQuery({
    queryKey: keys.hibpDomains,
    queryFn: () => api.get<HibpDomainList>('/admin/hibp-domains'),
  });
  const check = async () => {
    setError(null);
    try {
      const r = await api.post<{ queued: number }>('/admin/hibp-domains/check');
      setQueued(r.queued);
      setTimeout(() => void qc.invalidateQueries({ queryKey: keys.hibpDomains }), 3000);
    } catch (e) {
      setError(e);
    }
  };
  const data = q.data;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1">
          <h1 className="text-2xl font-semibold">{t('hibpDomains.title')}</h1>
          <p className="mt-1 text-fg-muted">{t('hibpDomains.intro')}</p>
        </div>
        {data?.enabled && (
          <Button variant="secondary" size="sm" onClick={() => void check()}>
            <RefreshCw aria-hidden className="size-4" />
            {t('hibpDomains.checkNow')}
          </Button>
        )}
      </div>
      <Alert tone="info">{t('hibpDomains.ownOnly')}</Alert>
      <ErrorMessage error={error ?? q.error} />
      {queued !== null && <Alert tone="ok">{t('hibpDomains.queued', { count: queued })}</Alert>}
      {data && !data.enabled && (
        <Alert tone="info">
          {t('hibpDomains.off')}{' '}
          <Link to="/settings/privacy" className="font-medium underline">
            {t('nav.privacy')}
          </Link>
        </Alert>
      )}
      {data?.enabled && data.domains.length === 0 && <Alert tone="info">{t('hibpDomains.noDomains')}</Alert>}
      {data?.domains.map((d) => (
        <Card key={d.domain} className="space-y-3" data-domain={d.domain}>
          <div>
            <CardTitle dir="ltr" className="text-start">
              {d.domain}
            </CardTitle>
            <CardDescription>
              {d.checkedAt
                ? t('hibpDomains.checked', { when: fmt.dateTime(d.checkedAt) })
                : t('hibpDomains.notChecked')}
              {d.error && <span className="text-danger"> · {t('hibpDomains.error', { code: d.error })}</span>}
            </CardDescription>
          </div>
          {d.checkedAt && d.breaches.length === 0 && <p className="text-sm">{t('hibpDomains.noBreaches')}</p>}
          {d.breaches.length > 0 && (
            <table className="w-full text-sm">
              <caption className="sr-only">{t('hibpDomains.breachesCaption', { domain: d.domain })}</caption>
              <thead>
                <tr className="text-start text-fg-muted">
                  <th className="py-1 text-start font-medium">{t('hibpDomains.address')}</th>
                  <th className="py-1 text-start font-medium">{t('hibpDomains.breaches')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {d.breaches.map((b) => (
                  <tr key={b.alias}>
                    <td className="py-1 pe-3" dir="ltr">
                      {b.alias}@{d.domain}
                    </td>
                    <td className="py-1" dir="ltr">
                      {b.names.join(', ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {d.stealer && d.stealer.length > 0 && (
            <div className="space-y-1 text-sm">
              <h3 className="font-medium text-danger">{t('hibpDomains.stealerTitle')}</h3>
              <ul className="space-y-1">
                {d.stealer.map((s) => (
                  <li key={s.alias} dir="ltr">
                    {s.alias}@{d.domain}: {s.sites.join(', ')}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      ))}
      <p className="text-xs text-fg-muted">
        {t('identities.hibpAttribution')}{' '}
        <a className="underline" href="https://haveibeenpwned.com" target="_blank" rel="noreferrer noopener">
          Have I Been Pwned
        </a>{' '}
        (
        <a
          className="underline"
          href="https://creativecommons.org/licenses/by/4.0/"
          target="_blank"
          rel="noreferrer noopener"
        >
          CC BY 4.0
        </a>
        ) · {t('hibpDomains.howTo')} <code dir="ltr">docs/hibp-domains.md</code>
      </p>
    </div>
  );
}
