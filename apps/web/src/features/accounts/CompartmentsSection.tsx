import { useQuery } from '@tanstack/react-query';
import { AtSign } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Compartments, Identity } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { keys } from '../../lib/queries.ts';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';

/** Email compartmentalization (PLAN §2.3, ADR 0028): accounts per address, critical ones apart. */
export function CompartmentsSection({ version, identities }: { version: string; identities: Identity[] }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: [...keys.identities, 'compartments', version],
    queryFn: () => api.get<Compartments>('/identities/compartments'),
  });
  const c = q.data;
  if (!c || c.emails.length === 0) return null;
  const label = new Map(identities.map((i) => [i.id, i.label]));
  const rows = [...c.emails].sort(
    (a, b) => b.critical - a.critical || b.critical + b.high + b.normal - (a.critical + a.high + a.normal),
  );
  return (
    <Card className="space-y-4" data-compartments>
      <div>
        <CardTitle>{t('accounts.compartments.title')}</CardTitle>
        <CardDescription>{t('accounts.compartments.intro')}</CardDescription>
      </div>
      {c.score !== null && (
        <p className="text-sm font-medium" data-compartment-score={c.score}>
          {t('accounts.compartments.score', { score: c.score })}
        </p>
      )}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.identityId} className="text-sm" data-compartment={r.identityId}>
            <div className="flex items-center gap-2">
              <AtSign aria-hidden className="size-4 shrink-0 text-fg-muted" />
              <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
                {label.get(r.identityId) ?? t('accounts.compartments.unlabelled')}
              </span>
              <span className="shrink-0 text-xs text-fg-muted">
                {t('accounts.compartments.row', { critical: r.critical, high: r.high, normal: r.normal })}
              </span>
            </div>
            {c.sharedWithCritical.includes(r.identityId) && (
              <p className="ms-6 text-xs text-danger">{t('accounts.compartments.shared')}</p>
            )}
            {c.aliasCandidates.includes(r.identityId) && (
              <p className="ms-6 text-xs text-fg-muted">{t('accounts.compartments.alias')}</p>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-fg-muted">{t('accounts.compartments.note')}</p>
    </Card>
  );
}
