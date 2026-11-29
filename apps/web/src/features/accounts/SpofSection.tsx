import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Phone, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Account, Identity, SpofReport } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { TierBadge } from './TierBadge.tsx';

/** SMS / phone single-point-of-failure report (PLAN §2.3). */
export function SpofSection({ accounts, identities }: { accounts: Account[]; identities: Identity[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({
    queryKey: [...keys.spof, accounts.map((a) => a.updatedAt).join()],
    queryFn: () => api.get<SpofReport>('/accounts/sms-spof'),
  });
  if (accounts.length === 0) return null;
  const groups = q.data?.groups ?? [];
  const phone = (id: string | null) => {
    const i = identities.find((x) => x.id === id);
    return i ? (i.label ? `${i.label} — ${i.value}` : i.value) : t('accounts.spof.unassigned');
  };
  const lock = async (phoneIdentityId: string, locked: boolean) => {
    setError(null);
    try {
      await api.put('/accounts/sms-spof/carrier-lock', { phoneIdentityId, locked });
      await qc.invalidateQueries({ queryKey: keys.spof });
    } catch (e) {
      setError(e);
    }
  };

  return (
    <Card className="space-y-4">
      <div>
        <CardTitle>{t('accounts.spof.title')}</CardTitle>
        <CardDescription>{t('accounts.spof.intro')}</CardDescription>
      </div>
      <details className="rounded-xl bg-surface-muted p-4 text-sm">
        <summary className="cursor-pointer font-medium">{t('accounts.spof.simSwapTitle')}</summary>
        <p className="mt-2">{t('accounts.spof.simSwapBody')}</p>
      </details>
      <ErrorMessage error={error ?? q.error} />
      {q.data && groups.length === 0 && <Alert tone="ok">{t('accounts.spof.none')}</Alert>}
      {groups.map((g) => {
        const sole = g.accounts.filter((a) => a.soleFactor).length;
        return (
          <section
            key={g.phoneIdentityId ?? 'none'}
            className="space-y-2"
            aria-label={phone(g.phoneIdentityId)}
          >
            <div className="flex flex-wrap items-center gap-2">
              {g.phoneIdentityId ? (
                <Phone aria-hidden className="size-4 text-fg-muted" />
              ) : (
                <Smartphone aria-hidden className="size-4 text-fg-muted" />
              )}
              <h3 className="font-medium" dir={g.phoneIdentityId ? 'ltr' : undefined}>
                {phone(g.phoneIdentityId)}
              </h3>
              <span className="text-sm text-fg-muted">
                {t('accounts.spof.count', { count: g.accounts.length })}
                {sole > 0 && ` · ${t('accounts.spof.soleCount', { count: sole })}`}
              </span>
            </div>
            <ul className="space-y-1 ps-6">
              {g.accounts.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span dir="ltr">{a.label}</span>
                  <TierBadge tier={a.tier} />
                  <span className="text-xs text-fg-muted">
                    {a.via.map((v) => t(`accounts.spof.via.${v}`)).join(' · ')}
                  </span>
                  {a.soleFactor && (
                    <span className="rounded-full border border-danger/40 px-2 py-0.5 text-xs text-danger">
                      {t('accounts.spof.sole')}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {g.phoneIdentityId ? (
              <label className="flex items-start gap-2 ps-6 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-brand-700"
                  checked={g.carrierLocked}
                  onChange={(e) => void lock(g.phoneIdentityId!, e.target.checked)}
                />
                <span>
                  {t('accounts.spof.carrierLock')}
                  <span className="block text-xs text-fg-muted">{t('accounts.spof.carrierLockHelp')}</span>
                </span>
              </label>
            ) : (
              <p className="ps-6 text-xs text-fg-muted">{t('accounts.spof.unassignedHelp')}</p>
            )}
          </section>
        );
      })}
    </Card>
  );
}
