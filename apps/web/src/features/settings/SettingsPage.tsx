import { useQueryClient } from '@tanstack/react-query';
import { Fingerprint, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { LOCALES, type Locale, type LocaleInfo, type NumeralSystem, type Theme } from '@hirz/shared';
import { coverage } from '@hirz/i18n';
import { api, ApiError } from '../../lib/api.ts';
import { changeLocale } from '../../lib/i18n.ts';
import { keys, useMe } from '../../lib/queries.ts';
import { applyTheme } from '../../lib/theme.ts';
import { createPasskey, passkeysAvailable } from '../../lib/webauthn.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Select } from '../../components/ui/select.tsx';
import { TotpEnrollment } from '../auth/TotpEnrollment.tsx';
import { ProfilePicker } from '../checklist/ProfilePicker.tsx';
import { ReauthPanel } from './ReauthPanel.tsx';
import { SsoSection } from './SsoSection.tsx';
import { ApiTokensCard } from './ApiTokensCard.tsx';

export function SettingsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe();
  const [name, setName] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [needReauth, setNeedReauth] = useState<null | 'passkey' | 'password'>(null);
  const [showTotp, setShowTotp] = useState(false);
  if (!me.data) return null;
  const { user, security } = me.data;

  const patch = async (body: Record<string, string>) => {
    setError(null);
    try {
      qc.setQueryData(keys.me, await api.patch('/me', body));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError(e);
    }
  };

  const saveName = (e: FormEvent) => {
    e.preventDefault();
    if (name) void patch({ displayName: name });
  };

  const guarded = async (kind: 'passkey' | 'password', fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: keys.me });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reauth_required') setNeedReauth(kind);
      else setError(e);
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t('settings.title')}</h1>
      {saved && <Alert tone="ok">{t('common.saved')}</Alert>}
      <ErrorMessage error={error} />

      <Card className="space-y-4">
        <CardTitle>{t('settings.profile')}</CardTitle>
        <form onSubmit={saveName} className="flex items-end gap-3">
          <div className="flex-1">
            <Field label={t('setup.displayName')}>
              <Input
                value={name ?? user.displayName}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
              />
            </Field>
          </div>
          <Button type="submit" variant="secondary">
            {t('common.save')}
          </Button>
        </form>
      </Card>

      <Card className="space-y-4">
        <CardTitle>{t('settings.preferences')}</CardTitle>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('common.language')}>
            <Select
              value={user.locale}
              onChange={async (e) => {
                const l = e.target.value as Locale;
                await changeLocale(l);
                await patch({ locale: l });
              }}
            >
              {LOCALES.map((l: LocaleInfo) => (
                <option key={l.code} value={l.code} lang={l.code}>
                  {l.tier === 'community'
                    ? t('settings.communityLocale', {
                        name: l.nativeName,
                        pct: Math.floor(coverage(l.code) * 100),
                      })
                    : l.nativeName}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('common.theme')}>
            <Select
              value={user.theme}
              onChange={async (e) => {
                const th = e.target.value as Theme;
                applyTheme(th);
                await patch({ theme: th });
              }}
            >
              <option value="system">{t('common.themeSystem')}</option>
              <option value="light">{t('common.themeLight')}</option>
              <option value="dark">{t('common.themeDark')}</option>
            </Select>
          </Field>
          <Field label={t('common.numerals')}>
            <Select
              value={user.numerals}
              onChange={(e) => void patch({ numerals: e.target.value as NumeralSystem })}
            >
              <option value="latn">{t('common.numeralsLatn')}</option>
              <option value="arab">{t('common.numeralsArab')}</option>
            </Select>
          </Field>
        </div>
      </Card>

      <Card>
        <ProfilePicker />
      </Card>

      <Card className="space-y-4">
        <CardTitle>{t('settings.security')}</CardTitle>
        {needReauth && (
          <ReauthPanel
            hasPasskey={security.passkeys.length > 0}
            hasPassword={security.totpEnabled}
            onDone={async () => {
              setNeedReauth(null);
              await qc.invalidateQueries({ queryKey: keys.me });
            }}
          />
        )}
        <section className="space-y-2">
          <h3 className="font-medium">{t('settings.passkeys')}</h3>
          {security.passkeys.length === 0 && (
            <p className="text-sm text-fg-muted">{t('settings.noPasskeys')}</p>
          )}
          <ul className="divide-y divide-border rounded-xl border border-border">
            {security.passkeys.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                <Fingerprint aria-hidden className="size-4 text-brand-700 dark:text-brand-500" />
                <span className="font-medium">{p.name}</span>
                <span className="text-fg-muted">
                  {t('settings.addedOn', { date: new Date(p.createdAt) })}
                </span>
                <span className="ms-auto rounded-full bg-surface-muted px-2 py-0.5 text-xs">
                  {t('settings.prf')}: {t(p.prfSupported ? 'settings.prfYes' : 'settings.prfNo')}
                </span>
              </li>
            ))}
          </ul>
          {passkeysAvailable() && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void guarded('passkey', () => createPasskey())}
            >
              <Plus aria-hidden className="size-4" />
              {t('settings.addPasskey')}
            </Button>
          )}
        </section>
        <section className="space-y-2">
          <h3 className="font-medium">{t('settings.passwordFallback')}</h3>
          <p className="text-sm text-fg-muted">
            {t(security.totpEnabled ? 'settings.passwordOn' : 'settings.passwordOff')}
          </p>
          {!showTotp && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                void guarded('password', async () => {
                  // Probe the re-auth requirement before showing the form.
                  if (me.data && (!me.data.reauthValidUntil || me.data.reauthValidUntil < Date.now())) {
                    throw new ApiError('reauth_required', 401);
                  }
                  setShowTotp(true);
                })
              }
            >
              {t(security.totpEnabled ? 'settings.changePassword' : 'settings.setUpPassword')}
            </Button>
          )}
          {showTotp && (
            <TotpEnrollment
              onDone={async () => {
                setShowTotp(false);
                await qc.invalidateQueries({ queryKey: keys.me });
              }}
            />
          )}
        </section>
        <SsoSection guarded={guarded} />
      </Card>

      <ApiTokensCard />
    </div>
  );
}
