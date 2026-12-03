import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fingerprint, KeyRound, PlayCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { OidcStatus } from '@hirz/shared';
import { api, ApiError } from '../../lib/api.ts';
import { oidcResult } from '../../lib/oidc.ts';
import { keys, useStatus } from '../../lib/queries.ts';
import { passkeysAvailable, signInWithPasskey } from '../../lib/webauthn.ts';
import { BrandMark } from '../../components/BrandMark.tsx';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { PreferencesBar } from '../../components/PreferencesBar.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';

export function LoginPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const demoMode = useStatus().data?.demoMode ?? false;
  const canPasskey = passkeysAvailable() && !demoMode;
  const [showPassword, setShowPassword] = useState(!canPasskey);
  const [form, setForm] = useState({ handle: '', password: '', totp: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const oidc = useQuery({ queryKey: keys.oidc, queryFn: () => api.get<OidcStatus>('/auth/oidc') }).data;
  const [result] = useState(oidcResult);

  const finish = async () => {
    await qc.invalidateQueries({ queryKey: keys.me });
    await navigate({ to: '/' });
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await finish();
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'passkey_cancelled')) setError(err);
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.post('/auth/password/login', {
        handle: form.handle,
        password: form.password,
        totp: form.totp || undefined,
      });
    });
  };

  return (
    <div className="grid min-h-dvh place-items-center px-4 py-8">
      <div className="w-full max-w-sm space-y-6">
        <header className="flex items-center justify-between">
          <BrandMark />
          <PreferencesBar signedIn={false} />
        </header>
        <Card className="space-y-5">
          <h1 className="text-xl font-semibold">{t('login.title')}</h1>
          {demoMode && (
            <div className="space-y-3">
              <p className="text-sm text-fg-muted">{t('demo.loginBody')}</p>
              <Button
                size="lg"
                className="w-full"
                disabled={busy}
                onClick={() => void run(async () => void (await api.post('/demo/login')))}
              >
                <PlayCircle aria-hidden className="size-5" />
                {t('demo.enter')}
              </Button>
            </div>
          )}
          {canPasskey && (
            <Button size="lg" className="w-full" disabled={busy} onClick={() => void run(signInWithPasskey)}>
              <Fingerprint aria-hidden className="size-5" />
              {t('login.passkey')}
            </Button>
          )}
          {oidc?.enabled && (
            <Button
              size="lg"
              variant={canPasskey ? 'secondary' : 'primary'}
              className="w-full"
              disabled={busy}
              onClick={() => window.location.assign('/api/v1/auth/oidc/login')}
            >
              <KeyRound aria-hidden className="size-5" />
              {t('sso.signIn', { name: oidc.name })}
            </Button>
          )}
          {oidc?.enabled && result && (
            <Alert tone="warn" data-testid="oidc-result">
              {t(`sso.result.${result}`, { name: oidc.name })}
            </Alert>
          )}
          {canPasskey && !showPassword && (
            <Button variant="ghost" className="w-full" onClick={() => setShowPassword(true)}>
              {t('login.usePassword')}
            </Button>
          )}
          {showPassword && !demoMode && (
            <form onSubmit={submit} className="space-y-4">
              {canPasskey && <p className="text-center text-xs text-fg-muted">{t('login.or')}</p>}
              <Field label={t('login.handle')}>
                <Input
                  dir="ltr"
                  autoComplete="username"
                  value={form.handle}
                  onChange={(e) => setForm({ ...form, handle: e.target.value })}
                  required
                />
              </Field>
              <Field label={t('login.password')}>
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  required
                />
              </Field>
              <Field label={t('login.totp')}>
                <Input
                  dir="ltr"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={form.totp}
                  onChange={(e) => setForm({ ...form, totp: e.target.value.replace(/\D/g, '') })}
                />
              </Field>
              <Button
                type="submit"
                variant={canPasskey ? 'secondary' : 'primary'}
                className="w-full"
                disabled={busy}
              >
                {t('login.submit')}
              </Button>
            </form>
          )}
          <ErrorMessage error={error} />
        </Card>
      </div>
    </div>
  );
}
