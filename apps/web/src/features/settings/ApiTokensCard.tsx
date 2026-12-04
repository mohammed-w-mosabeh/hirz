import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  API_TOKEN_DEFAULT_DAYS,
  API_TOKEN_MAX,
  API_TOKEN_MAX_DAYS,
  API_TOKEN_SCOPES,
  type ApiTokenCreated,
  type ApiTokenList,
  type ApiTokenScope,
} from '@hirz/shared';
import { api, ApiError } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys, useMe } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { ReauthPanel } from './ReauthPanel.tsx';

/** Personal API tokens (ADR 0040): create (shown once), list, revoke. */
export function ApiTokensCard() {
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: keys.apiTokens, queryFn: () => api.get<ApiTokenList>('/me/tokens') });
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiTokenScope[]>(['read']);
  const [days, setDays] = useState(String(API_TOKEN_DEFAULT_DAYS));
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<(() => Promise<void>) | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reauth_required') setPending(() => fn);
      else setError(e);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = { name, scopes, expiresInDays: Number(days) };
    void run(async () => {
      const res = await api.post<ApiTokenCreated>('/me/tokens', body);
      setCreated(res.token);
      setCopied(false);
      setName('');
      await qc.invalidateQueries({ queryKey: keys.apiTokens });
    });
  };

  const toggle = (s: ApiTokenScope) =>
    setScopes((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  const tokens = q.data?.tokens ?? [];
  const security = me.data?.security;

  return (
    <Card className="space-y-4" data-testid="api-tokens">
      <div>
        <CardTitle>{t('tokens.title')}</CardTitle>
        <CardDescription>{t('tokens.intro')}</CardDescription>
      </div>
      <ErrorMessage error={error} />
      {pending && security && (
        <ReauthPanel
          hasPasskey={security.passkeys.length > 0}
          hasPassword={security.totpEnabled}
          onDone={() => {
            const fn = pending;
            setPending(null);
            void run(fn);
          }}
        />
      )}
      {created && (
        <Alert tone="ok">
          <strong className="block">{t('tokens.created')}</strong>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code
              className="break-all rounded bg-surface px-2 py-1 font-mono text-xs text-fg"
              dir="ltr"
              data-testid="new-token"
            >
              {created}
            </code>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void navigator.clipboard.writeText(created).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }
            >
              {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
              {t(copied ? 'tokens.copied' : 'tokens.copy')}
            </Button>
          </div>
        </Alert>
      )}

      {tokens.length === 0 ? (
        <p className="text-sm text-fg-muted">{t('tokens.empty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {tokens.map((tk) => (
            <li
              key={tk.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2"
              data-token={tk.id}
            >
              <div className="text-sm">
                <span className="font-medium">{tk.name}</span>{' '}
                <span className="text-fg-muted">
                  · {tk.scopes.map((s) => t(`tokens.scope.${s}`)).join(', ')}
                </span>
                <div className="text-xs text-fg-muted">
                  {t('tokens.expires', { date: f.date(tk.expiresAt) })} ·{' '}
                  {tk.lastUsedAt
                    ? t('tokens.lastUsed', { date: f.dateTime(tk.lastUsedAt) })
                    : t('tokens.neverUsed')}
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void run(async () => {
                    qc.setQueryData(keys.apiTokens, await api.del<ApiTokenList>(`/me/tokens/${tk.id}`));
                  })
                }
              >
                {t('tokens.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {tokens.length < API_TOKEN_MAX && (
        <form onSubmit={submit} className="space-y-3 border-t border-border pt-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('tokens.name')}>
              <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
            </Field>
            <Field label={t('tokens.days')} help={t('tokens.daysHelp')}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={API_TOKEN_MAX_DAYS}
                required
                value={days}
                onChange={(e) => setDays(e.target.value)}
              />
            </Field>
          </div>
          <fieldset className="space-y-1">
            <legend className="text-sm font-medium">{t('tokens.scopes')}</legend>
            {API_TOKEN_SCOPES.map((s) => (
              <label key={s} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 size-4 accent-brand-700"
                  checked={scopes.includes(s)}
                  onChange={() => toggle(s)}
                />
                <span>
                  {t(`tokens.scope.${s}`)} —{' '}
                  <span className="text-fg-muted">{t(`tokens.scopeHelp.${s}`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {scopes.includes('write') && <Alert tone="warn">{t('tokens.writeWarning')}</Alert>}
          <Button type="submit" disabled={!name.trim() || scopes.length === 0}>
            {t('tokens.create')}
          </Button>
        </form>
      )}
    </Card>
  );
}
