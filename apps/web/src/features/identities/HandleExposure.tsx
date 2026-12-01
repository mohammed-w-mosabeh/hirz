import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Search } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { USERNAME_SITES, siteUrl, type HandleReport, type Identity } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Button } from '../../components/ui/button.tsx';

/** "Accounts you may have forgotten": where the user's own handle has a profile (ADR 0034). */
export function HandleExposure({ identity }: { identity: Identity }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const key = [...keys.identities, 'handles', identity.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get<HandleReport>(`/identities/${identity.id}/handles`),
    // While a check runs, look again every few seconds.
    refetchInterval: (query) => (query.state.data?.pending ? 3000 : false),
  });
  const r = q.data;
  const act = async (fn: () => Promise<HandleReport>) => {
    setError(null);
    try {
      qc.setQueryData(key, await fn());
      await qc.invalidateQueries({ queryKey: keys.findings });
    } catch (e) {
      setError(e);
    }
  };
  const site = (k: string) => USERNAME_SITES.find((s) => s.key === k)!;
  const domainOf = (k: string) =>
    new URL(site(k).probe.replace('{}', 'x')).hostname.split('.').slice(-2).join('.');
  const open = (r?.hits ?? []).filter((h) => h.status === 'found');
  const done = (r?.hits ?? []).filter((h) => h.status !== 'found');
  return (
    <div className="basis-full space-y-2 rounded-xl border border-border p-3 text-sm" data-handle-exposure>
      <p className="text-fg-muted">{t('identities.handles.intro')}</p>
      {r && !r.enabled && <p className="text-xs text-fg-muted">{t('identities.handles.off')}</p>}
      {r?.enabled && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            variant="secondary"
            disabled={r.pending}
            onClick={() => void act(() => api.post<HandleReport>(`/identities/${identity.id}/handles/check`))}
          >
            <Search aria-hidden className="size-4" />
            {r.pending ? t('identities.handles.checking') : t('identities.handles.check')}
          </Button>
          <span className="text-xs text-fg-muted">
            {r.checkedAt
              ? t('identities.handles.checkedAt', { date: fmt.dateTime(r.checkedAt), unknown: r.unknown })
              : t('identities.handles.never')}
          </span>
        </div>
      )}
      <ErrorMessage error={error ?? q.error} />
      {r?.checkedAt && open.length === 0 && done.length === 0 && (
        <p className="text-xs">{t('identities.handles.none', { count: USERNAME_SITES.length })}</p>
      )}
      {open.length > 0 && (
        <ul className="divide-y divide-border">
          {open.map((h) => (
            <li key={h.site} className="flex flex-wrap items-center gap-2 py-2" data-handle-site={h.site}>
              <a
                href={siteUrl(site(h.site).profile ?? site(h.site).probe, identity.value)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex flex-1 items-center gap-1 font-medium underline"
              >
                {site(h.site).name}
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
              {h.inInventory ? (
                <span className="text-xs text-ok">{t('identities.handles.inInventory')}</span>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void act(async () => {
                        await api.post('/accounts', { domain: domainOf(h.site), identityId: identity.id });
                        return api.patch<HandleReport>(`/identities/${identity.id}/handles/${h.site}`, {
                          status: 'added',
                        });
                      })
                    }
                  >
                    {t('identities.handles.add')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void act(() =>
                        api.patch<HandleReport>(`/identities/${identity.id}/handles/${h.site}`, {
                          status: 'dismissed',
                        }),
                      )
                    }
                  >
                    {t('identities.handles.notMine')}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {done.length > 0 && (
        <p className="text-xs text-fg-muted">
          {t('identities.handles.answered', {
            sites: done.map((h) => site(h.site).name).join(', '),
          })}
        </p>
      )}
    </div>
  );
}
