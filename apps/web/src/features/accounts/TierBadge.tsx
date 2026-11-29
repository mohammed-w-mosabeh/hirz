import { useTranslation } from 'react-i18next';
import type { Tier } from '@hirz/shared';

export function TierBadge({ tier }: { tier: Tier }) {
  const { t } = useTranslation();
  const tone =
    tier === 'critical'
      ? 'border-danger/40 text-danger'
      : tier === 'high'
        ? 'border-warn/40 text-warn'
        : 'border-border text-fg-muted';
  return (
    <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${tone}`}>
      {t(`accounts.tier.${tier}`)}
    </span>
  );
}
