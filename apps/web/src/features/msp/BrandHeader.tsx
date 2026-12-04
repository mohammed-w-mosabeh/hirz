import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Branding } from '@hirz/shared';
import { brandingQuery } from '../../lib/queries.ts';

/** The provider's mark on printed sheets (ADR 0046). Renders nothing while MSP mode is off. */
export function BrandHeader({ branding }: { branding?: Branding | null }) {
  const { t } = useTranslation();
  const q = useQuery({ ...brandingQuery, enabled: branding === undefined });
  const b = branding === undefined ? q.data?.branding : branding;
  const ref = useRef<HTMLDivElement>(null);
  // Through the CSSOM: the CSP allows no inline style attributes (style-src 'self').
  useLayoutEffect(() => {
    if (b?.accent) ref.current?.style.setProperty('border-color', b.accent);
  }, [b?.accent]);
  if (!b) return null;
  return (
    <div
      ref={ref}
      className="flex items-center gap-3 border-b-4 border-border pb-3 print:[print-color-adjust:exact]"
      data-testid="brand-header"
    >
      {b.logo && <img src={b.logo} alt="" className="h-10 max-w-40 object-contain" />}
      <div className="min-w-0">
        <p className="font-semibold">{t('msp.preparedWith', { provider: b.name })}</p>
        {b.contact && (
          <p className="text-sm text-fg-muted" dir="auto">
            {b.contact}
          </p>
        )}
      </div>
    </div>
  );
}
