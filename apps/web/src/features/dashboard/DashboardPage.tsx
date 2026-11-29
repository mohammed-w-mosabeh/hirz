import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { providersQuery, useMe } from '../../lib/queries.ts';
import { Alert } from '../../components/ui/alert.tsx';
import { ProgressCard } from './ProgressCard.tsx';
import { ScoreCard } from './ScoreCard.tsx';
import { WeekCard } from './WeekCard.tsx';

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
      <div className="grid gap-4 lg:grid-cols-2">
        <ScoreCard />
        <WeekCard />
      </div>
      <ProgressCard />
    </div>
  );
}
