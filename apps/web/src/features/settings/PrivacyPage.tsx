import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, KeyRound, ShieldAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { PROVIDER_CATEGORIES, type ProviderList, type ProviderStatus } from '@hirz/shared';
import { api, ApiError } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys, providersQuery, useMe } from '../../lib/queries.ts';
import { useProviderText } from '../../lib/providers.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { ReauthPanel } from './ReauthPanel.tsx';

/** Settings → Privacy (PLAN §5.4): every external provider, what it receives, and its switch. */
export function PrivacyPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe();
  const list = useQuery(providersQuery);
  const [error, setError] = useState<unknown>(null);
  const [needReauth, setNeedReauth] = useState(false);
  const isAdmin = me.data?.user.role === 'admin';

  const update = async (id: string, body: { enabled?: boolean; apiKey?: string | null }) => {
    setError(null);
    try {
      qc.setQueryData(
        keys.providers,
        await api.put<ProviderList>(`/admin/providers/${encodeURIComponent(id)}`, body),
      );
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reauth_required') setNeedReauth(true);
      else setError(e);
      return false;
    }
  };

  const markReviewed = async () => {
    setError(null);
    try {
      qc.setQueryData(keys.providers, await api.post<ProviderList>('/admin/providers/reviewed'));
    } catch (e) {
      setError(e);
    }
  };

  if (!list.data || !me.data) return <ErrorMessage error={list.error} />;
  const { providers, egressEnabled, reviewed, pluginErrors } = list.data;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">{t('privacy.title')}</h1>
        <p className="text-fg-muted">{t('privacy.intro')}</p>
      </div>
      {!egressEnabled && <Alert tone="info">{t('privacy.egressDisabled')}</Alert>}
      {!isAdmin && <Alert tone="info">{t('privacy.adminOnly')}</Alert>}
      {isAdmin && !reviewed && (
        <Alert tone="warn">
          <strong className="block">{t('privacy.reviewTitle')}</strong>
          <span className="block">{t('privacy.reviewBody')}</span>
          <Button size="sm" className="mt-3" onClick={() => void markReviewed()}>
            {t('privacy.reviewDone')}
          </Button>
        </Alert>
      )}
      {needReauth && (
        <ReauthPanel
          hasPasskey={me.data.security.passkeys.length > 0}
          hasPassword={me.data.security.totpEnabled}
          onDone={async () => {
            setNeedReauth(false);
            await qc.invalidateQueries({ queryKey: keys.me });
          }}
        />
      )}
      <ErrorMessage error={error} />
      {isAdmin && pluginErrors && pluginErrors.length > 0 && (
        <Alert tone="warn" data-testid="plugin-errors">
          <strong className="block">{t('privacy.pluginErrors')}</strong>
          <ul className="mt-1 list-disc ps-5 text-sm">
            {pluginErrors.map((e) => (
              <li key={e.file} dir="ltr">
                {e.file}: {e.error}
              </li>
            ))}
          </ul>
        </Alert>
      )}

      {PROVIDER_CATEGORIES.map((cat) => (
        <Card key={cat} className="space-y-4">
          <CardTitle>{t(`privacy.category.${cat}`)}</CardTitle>
          <ul className="divide-y divide-border">
            {providers
              .filter((p) => p.category === cat)
              .map((p) => (
                <ProviderRow key={p.id} p={p} canEdit={isAdmin} onUpdate={update} />
              ))}
          </ul>
        </Card>
      ))}
    </div>
  );
}

function ProviderRow({
  p,
  canEdit,
  onUpdate,
}: {
  p: ProviderStatus;
  canEdit: boolean;
  onUpdate: (id: string, body: { enabled?: boolean; apiKey?: string | null }) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const text = useProviderText();
  const [keyInput, setKeyInput] = useState('');
  const needsKey = p.apiKey === 'required';
  // Shares another provider's key (ADR 0023): can't be switched on until that key is set.
  const sharedKeyMissing = !!p.keyFrom && !p.hasKey;
  const switchId = `provider-${p.id}`;

  const saveKey = async (e: FormEvent) => {
    e.preventDefault();
    if (await onUpdate(p.id, { apiKey: keyInput })) setKeyInput('');
  };

  return (
    <li className="space-y-3 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <label htmlFor={switchId} className="font-medium">
            {text(p)}
          </label>
          {p.plugin && (
            <span className="ms-2 rounded bg-surface-muted px-1.5 py-0.5 text-xs text-fg-muted">
              {t('privacy.pluginBadge')}
            </span>
          )}
          <CardDescription>{text(p, 'purpose')}</CardDescription>
        </div>
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          className="mt-1 size-5 accent-brand-700"
          checked={p.enabled}
          disabled={!canEdit || (((needsKey && !p.hasKey) || sharedKeyMissing) && !p.enabled)}
          aria-describedby={`${switchId}-sends`}
          onChange={(e) => void onUpdate(p.id, { enabled: e.target.checked })}
        />
      </div>
      <p
        id={`${switchId}-sends`}
        className={p.personal ? 'flex gap-2 text-sm text-warn' : 'flex gap-2 text-sm text-fg-muted'}
      >
        {p.personal && <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0" />}
        <span>
          <strong>{t('privacy.sends')}</strong> {text(p, 'sends')}
        </span>
      </p>
      {!p.termsVerified && (
        <p className="flex gap-2 text-sm text-warn" data-testid={`terms-unverified-${p.id}`}>
          <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{t('privacy.termsUnverified')}</span>
        </p>
      )}
      {p.keyFrom && (
        <p className="text-sm text-fg-muted">
          {t(p.hasKey ? 'privacy.sharedKey' : 'privacy.sharedKeyMissing', {
            provider: text(p.keyFrom),
          })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
        <span dir="ltr">{p.userHost ? t('privacy.userHost') : p.hosts.join(', ')}</span>
        <span>
          {p.lastUsedAt
            ? t('privacy.lastUsed', { when: fmt.dateTime(p.lastUsedAt) })
            : t('privacy.neverUsed')}
        </span>
        {p.lastError && <span className="text-danger">{t('privacy.lastError', { code: p.lastError })}</span>}
        <a
          href={p.termsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 underline"
        >
          {t('privacy.terms')}
          <ExternalLink aria-hidden className="size-3" />
        </a>
      </div>
      {needsKey && canEdit && (
        <form onSubmit={saveKey} className="flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1">
            <Field label={p.hasKey ? t('privacy.keySet') : t('privacy.keyMissing')}>
              <Input
                type="password"
                dir="ltr"
                autoComplete="off"
                value={keyInput}
                placeholder={p.hasKey ? '••••••••' : ''}
                onChange={(e) => setKeyInput(e.target.value.trim())}
                minLength={8}
                maxLength={256}
              />
            </Field>
          </div>
          <Button type="submit" variant="secondary" size="sm" disabled={keyInput.length < 8}>
            <KeyRound aria-hidden className="size-4" />
            {t('privacy.saveKey')}
          </Button>
          {p.hasKey && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void onUpdate(p.id, { apiKey: null, enabled: false })}
            >
              {t('privacy.removeKey')}
            </Button>
          )}
        </form>
      )}
    </li>
  );
}
