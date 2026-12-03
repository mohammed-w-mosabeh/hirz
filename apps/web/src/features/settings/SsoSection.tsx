import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { OidcStatus } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { oidcResult } from '../../lib/oidc.ts';
import { keys } from '../../lib/queries.ts';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';

/** Link or unlink the instance's OIDC provider (ADR 0038). Hidden when OIDC isn't configured. */
export function SsoSection({
  guarded,
}: {
  guarded: (kind: 'passkey', fn: () => Promise<unknown>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [result] = useState(oidcResult);
  const q = useQuery({ queryKey: keys.oidc, queryFn: () => api.get<OidcStatus>('/auth/oidc') });
  const s = q.data;
  if (!s?.enabled) return null;
  return (
    <section className="space-y-2" data-testid="sso">
      <h3 className="font-medium">{t('sso.title', { name: s.name })}</h3>
      {result === 'linked' && <Alert tone="ok">{t('sso.result.linked', { name: s.name })}</Alert>}
      {result && result !== 'linked' && (
        <Alert tone="warn">{t(`sso.result.${result}`, { name: s.name })}</Alert>
      )}
      <p className="text-sm text-fg-muted">
        {s.linked ? t('sso.linked', { date: fmt.date(s.linkedAt!) }) : t('sso.notLinked', { name: s.name })}
      </p>
      <p className="text-xs text-fg-muted">{t('sso.note')}</p>
      {s.linked ? (
        <Button
          variant="secondary"
          size="sm"
          onClick={() =>
            void guarded('passkey', async () =>
              qc.setQueryData(keys.oidc, await api.del<OidcStatus>('/auth/oidc/identity')),
            )
          }
        >
          {t('sso.unlink', { name: s.name })}
        </Button>
      ) : (
        <Button
          variant="secondary"
          size="sm"
          onClick={() =>
            void guarded('passkey', async () => {
              const { url } = await api.post<{ url: string }>('/auth/oidc/link');
              window.location.assign(url);
            })
          }
        >
          <KeyRound aria-hidden className="size-4" />
          {t('sso.link', { name: s.name })}
        </Button>
      )}
    </section>
  );
}
