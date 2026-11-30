import { useQuery } from '@tanstack/react-query';
import { Bug } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BreachStatus, Identity, InfostealerHit, InfostealerHitList } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';

const STEPS = ['clean', 'sessions', 'passwords', 'tokens', 'twofa'] as const;

/** Infostealer exposure (PLAN §2.2, ADR 0023). */
export function InfostealerSection({
  identities,
  enabled,
  act,
}: {
  identities: Identity[];
  enabled: boolean;
  act: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [showResolved, setShowResolved] = useState(false);
  const q = useQuery({
    queryKey: keys.infostealer,
    queryFn: () => api.get<InfostealerHitList>('/infostealer-hits'),
  });
  const hits = q.data?.hits ?? [];
  const visible = hits.filter((h) => showResolved || h.status !== 'resolved');
  const resolved = hits.length - hits.filter((h) => h.status !== 'resolved').length;
  if (!enabled && hits.length === 0) return null;

  return (
    <section className="space-y-4" aria-labelledby="stealer-heading">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="stealer-heading" className="text-lg font-semibold">
          {t('infostealer.title')}
        </h2>
        {resolved > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setShowResolved(!showResolved)}>
            {t(showResolved ? 'breaches.hideResolved' : 'breaches.showResolved', { count: resolved })}
          </Button>
        )}
      </div>
      <p className="text-sm text-fg-muted">{t('infostealer.intro')}</p>
      <ErrorMessage error={q.error} />
      {q.data && visible.length === 0 && (
        <Alert tone="ok">{t(hits.length ? 'infostealer.allResolved' : 'infostealer.none')}</Alert>
      )}
      {visible.map((h) => (
        <HitCard
          key={h.id}
          h={h}
          email={identities.find((i) => i.id === h.identityId)?.value}
          onStatus={(status) => act(() => api.patch(`/infostealer-hits/${h.id}`, { status }))}
        />
      ))}
    </section>
  );
}

function HitCard({
  h,
  email,
  onStatus,
}: {
  h: InfostealerHit;
  email: string | undefined;
  onStatus: (s: BreachStatus) => Promise<void>;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const inInventory = h.sites.filter((s) => s.accountId);
  return (
    <Card className="space-y-3" data-hit={h.provider}>
      <div className="flex flex-wrap items-start gap-2">
        <Bug aria-hidden className="mt-1 size-5 text-danger" />
        <div className="min-w-0 flex-1">
          <CardTitle>{t('infostealer.hitTitle')}</CardTitle>
          <CardDescription>
            {email && <span dir="ltr">{email}</span>}
            {email && ' · '}
            {h.observedAt
              ? t('infostealer.observed', { date: fmt.date(h.observedAt) })
              : t('infostealer.firstSeen', { date: fmt.date(h.firstSeen) })}
            {' · '}
            {t(`providers.${h.provider}.name`)}
          </CardDescription>
        </div>
        <span className="rounded-full border border-border px-2 py-0.5 text-xs">
          {t(`breaches.status.${h.status}`)}
        </span>
      </div>
      {(h.os || h.computerName) && (
        <p className="text-sm">
          {t('infostealer.device')}{' '}
          <span dir="ltr">{[h.computerName, h.os].filter(Boolean).join(' · ')}</span>
        </p>
      )}
      {h.services && (h.services.user !== null || h.services.corporate !== null) && (
        <p className="text-sm text-fg-muted">
          {t('infostealer.services', { user: h.services.user ?? 0, corporate: h.services.corporate ?? 0 })}
        </p>
      )}
      {h.sites.length > 0 && (
        <div className="space-y-1 text-sm">
          <p className="font-medium">{t('infostealer.sites', { count: h.sites.length })}</p>
          <ul className="flex flex-wrap gap-1.5" dir="ltr">
            {h.sites.slice(0, 100).map((s) => (
              <li
                key={s.domain}
                className={`rounded-full border px-2 py-0.5 text-xs ${s.accountId ? 'border-danger/50 text-danger' : 'border-border'}`}
              >
                {s.domain}
              </li>
            ))}
          </ul>
          {inInventory.length > 0 && (
            <p className="text-xs text-fg-muted">
              {t('infostealer.inInventory', { count: inInventory.length })}
            </p>
          )}
        </div>
      )}
      <div className="space-y-1 text-sm">
        <p className="font-medium">{t('infostealer.playbookTitle')}</p>
        <ol className="list-decimal space-y-1 ps-5">
          {STEPS.map((s) => (
            <li key={s}>{t(`infostealer.steps.${s}`)}</li>
          ))}
        </ol>
      </div>
      <div className="flex flex-wrap gap-2">
        {h.status !== 'acknowledged' && h.status !== 'resolved' && (
          <Button variant="secondary" size="sm" onClick={() => void onStatus('acknowledged')}>
            {t('breaches.acknowledge')}
          </Button>
        )}
        {h.status !== 'resolved' ? (
          <Button size="sm" onClick={() => void onStatus('resolved')}>
            {t('breaches.resolve')}
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => void onStatus('open')}>
            {t('breaches.reopen')}
          </Button>
        )}
      </div>
    </Card>
  );
}
