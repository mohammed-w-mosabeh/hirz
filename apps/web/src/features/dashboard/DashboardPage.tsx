import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarCheck, Gauge, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { providersQuery, useMe } from '../../lib/queries.ts';
import { Alert } from '../../components/ui/alert.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';

export function DashboardPage() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = me.data?.user.role === 'admin';
  const providers = useQuery({ ...providersQuery, enabled: isAdmin });
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">
        {t('dashboard.greeting', { name: me.data?.user.displayName ?? '' })}
      </h1>
      {isAdmin && providers.data && !providers.data.reviewed && (
        <Alert tone="warn">
          <strong className="block">{t('privacy.reviewTitle')}</strong>
          <span className="block">{t('privacy.reviewBody')}</span>
          <Link to="/settings/privacy" className="mt-2 inline-block font-medium underline">
            {t('dashboard.reviewProviders')}
          </Link>
        </Alert>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <div className="flex items-center gap-2">
            <Gauge aria-hidden className="size-5 text-brand-700 dark:text-brand-500" />
            <CardTitle>{t('dashboard.scoreTitle')}</CardTitle>
          </div>
          <div className="mt-4 flex items-center gap-4">
            <div
              aria-hidden
              className="grid size-24 place-items-center rounded-full border-8 border-border text-2xl font-semibold text-fg-muted"
            >
              —
            </div>
            <CardDescription>{t('dashboard.scoreEmpty')}</CardDescription>
          </div>
        </Card>
        <Card>
          <div className="flex items-center gap-2">
            <CalendarCheck aria-hidden className="size-5 text-brand-700 dark:text-brand-500" />
            <CardTitle>{t('dashboard.nextTitle')}</CardTitle>
          </div>
          <CardDescription className="mt-4">{t('dashboard.nextEmpty')}</CardDescription>
        </Card>
      </div>
      <Card>
        <div className="flex items-center gap-2">
          <ShieldCheck aria-hidden className="size-5 text-ok" />
          <CardTitle>{t('dashboard.foundationTitle')}</CardTitle>
        </div>
        <CardDescription>{t('dashboard.foundationBody')}</CardDescription>
      </Card>
    </div>
  );
}
