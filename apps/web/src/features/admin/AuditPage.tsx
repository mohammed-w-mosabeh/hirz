import { useInfiniteQuery } from '@tanstack/react-query';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AuditList } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys, useMe } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card } from '../../components/ui/card.tsx';

const PAGE = 50;

export function AuditPage() {
  const { t, i18n } = useTranslation();
  const fmt = useFormat();
  const me = useMe();
  const q = useInfiniteQuery({
    queryKey: keys.audit,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      api.get<AuditList>(`/admin/audit?limit=${PAGE}${pageParam ? `&beforeId=${pageParam}` : ''}`),
    getNextPageParam: (last) => (last.entries.length === PAGE ? last.entries.at(-1)?.id : undefined),
  });
  const chain = q.data?.pages[0]?.chain;
  const entries = q.data?.pages.flatMap((p) => p.entries) ?? [];
  const actionLabel = (a: string) => (i18n.exists(`audit.actions.${a}`) ? t(`audit.actions.${a}`) : a);
  const actorLabel = (actor: string | null) =>
    actor === null ? t('audit.system') : actor === me.data?.user.id ? me.data.user.displayName : actor;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('audit.title')}</h1>
        <p className="mt-1 text-sm text-fg-muted">{t('audit.intro')}</p>
      </div>
      {chain &&
        (chain.valid ? (
          <Alert tone="ok" data-testid="chain-status">
            <span className="inline-flex items-center gap-2">
              <ShieldCheck aria-hidden className="size-4" />
              {t('audit.chainValid', { count: chain.checked })}
            </span>
          </Alert>
        ) : (
          <Alert tone="danger" data-testid="chain-status">
            <span className="inline-flex items-center gap-2">
              <ShieldAlert aria-hidden className="size-4" />
              {t('audit.chainBroken', { id: chain.brokenAt })}
            </span>
          </Alert>
        ))}
      <ErrorMessage error={q.error} />
      <Card className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-surface-muted text-fg-muted">
            <tr>
              <th scope="col" className="px-4 py-2 text-start font-medium">
                {t('audit.at')}
              </th>
              <th scope="col" className="px-4 py-2 text-start font-medium">
                {t('audit.action')}
              </th>
              <th scope="col" className="px-4 py-2 text-start font-medium">
                {t('audit.actor')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {entries.length === 0 && !q.isLoading && (
              <tr>
                <td colSpan={3} className="px-4 py-6 text-center text-fg-muted">
                  {t('audit.empty')}
                </td>
              </tr>
            )}
            {entries.map((e) => (
              <tr key={e.id} data-action={e.action}>
                <td className="whitespace-nowrap px-4 py-2 text-fg-muted">{fmt.dateTime(e.at)}</td>
                <td className="px-4 py-2">{actionLabel(e.action)}</td>
                <td className="px-4 py-2 text-fg-muted">{actorLabel(e.actor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {q.hasNextPage && (
        <Button variant="secondary" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
          {t('audit.loadMore')}
        </Button>
      )}
    </div>
  );
}
