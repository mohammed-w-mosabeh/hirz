import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { TIERS, type Household, type SharedAccountList, type Tier } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Select } from '../../components/ui/select.tsx';
import { TierBadge } from '../accounts/TierBadge.tsx';

type Run = (fn: () => Promise<unknown>) => Promise<void>;
export const sharedQueryKey = ['household-accounts'] as const;

/** Shared household accounts (ADR 0019): router, ISP, streaming… One owner each; read-only for others. */
export function SharedAccounts({ h, myId, run }: { h: Household; myId: string; run: Run }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: sharedQueryKey,
    queryFn: () => api.get<SharedAccountList>('/household/accounts'),
  });
  const admin = h.myRole === 'admin';
  const active = h.members.filter((m) => m.active);
  const [form, setForm] = useState<{ domain: string; label: string; ownerId: string; tier: Tier | '' }>({
    domain: '',
    label: '',
    ownerId: myId,
    tier: '',
  });
  const refetch = () => q.refetch();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.post('/household/accounts', {
        domain: form.domain.trim().toLowerCase(),
        ownerId: form.ownerId,
        ...(form.label.trim() ? { label: form.label.trim() } : {}),
        ...(form.tier ? { tier: form.tier } : {}),
      });
      setForm({ ...form, domain: '', label: '' });
      await refetch();
    });
  };

  return (
    <Card data-testid="shared-accounts">
      <CardTitle>{t('family.shared.title')}</CardTitle>
      <CardDescription>{t('family.shared.intro')}</CardDescription>
      {q.data && q.data.accounts.length === 0 && (
        <p className="mt-3 text-sm text-fg-muted">{t('family.shared.none')}</p>
      )}
      <ul className="mt-3 divide-y divide-border">
        {q.data?.accounts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
            <div className="min-w-40 flex-1">
              <span className="font-medium">{a.label}</span>
              <span className="block text-fg-muted" dir="ltr">
                {a.domain}
              </span>
              <span className="block text-fg-muted">
                {a.effectiveMethods.length
                  ? a.effectiveMethods.map((m) => t(`accounts.method.${m}`)).join(' · ')
                  : t('family.shared.no2fa')}
              </span>
            </div>
            <TierBadge tier={a.tier} />
            {admin && a.reassignable ? (
              <Select
                className="w-auto"
                aria-label={t('family.shared.ownerOf', { name: a.label })}
                value={a.ownerId}
                onChange={(e) =>
                  void run(async () => {
                    await api.patch(`/household/accounts/${a.id}`, { ownerId: e.target.value });
                    await refetch();
                  })
                }
              >
                {active.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.displayName}
                  </option>
                ))}
              </Select>
            ) : (
              <span>{t('family.shared.owner', { name: a.ownerName })}</span>
            )}
            {(admin || a.ownerId === myId) && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void run(async () => {
                    await api.del(`/household/accounts/${a.id}`);
                    await refetch();
                  })
                }
              >
                {t('family.shared.unshare')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {admin && (
        <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-4">
          <Field label={t('family.shared.domain')}>
            <Input
              dir="ltr"
              value={form.domain}
              placeholder="example.com"
              onChange={(e) => setForm({ ...form, domain: e.target.value })}
              required
            />
          </Field>
          <Field label={t('family.shared.label')}>
            <Input
              value={form.label}
              maxLength={80}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
            />
          </Field>
          <Field label={t('family.shared.ownerLabel')}>
            <Select value={form.ownerId} onChange={(e) => setForm({ ...form, ownerId: e.target.value })}>
              {active.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('family.shared.tier')}>
            <Select
              value={form.tier}
              onChange={(e) => setForm({ ...form, tier: e.target.value as Tier | '' })}
            >
              <option value="">{t('family.shared.tierAuto')}</option>
              {TIERS.map((x) => (
                <option key={x} value={x}>
                  {t(`accounts.tier.${x}`)}
                </option>
              ))}
            </Select>
          </Field>
          <div className="sm:col-span-4">
            <Button type="submit" disabled={!form.domain.trim()}>
              {t('family.shared.add')}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
