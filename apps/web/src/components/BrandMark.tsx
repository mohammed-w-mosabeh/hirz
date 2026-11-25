import { ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function BrandMark() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-2 text-lg font-semibold">
      <span className="grid size-8 place-items-center rounded-lg bg-brand-700 text-white">
        <ShieldCheck aria-hidden className="size-5" />
      </span>
      {t('common.appName')}
    </span>
  );
}
