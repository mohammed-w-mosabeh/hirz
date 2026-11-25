import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api.ts';
import { passkeysAvailable, reauthWithPasskey } from '../../lib/webauthn.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';

export function ReauthPanel({
  hasPasskey,
  hasPassword,
  onDone,
}: {
  hasPasskey: boolean;
  hasPassword: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState({ password: '', totp: '' });
  const [error, setError] = useState<unknown>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      onDone();
    } catch (e) {
      setError(e);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post('/auth/reauth', { method: 'password', ...form }));
  };
  return (
    <div className="space-y-3 rounded-xl border border-border p-4">
      <Alert tone="warn">
        <strong className="block">{t('settings.reauthTitle')}</strong>
        {t('settings.reauthBody')}
      </Alert>
      {hasPasskey && passkeysAvailable() && (
        <Button onClick={() => void run(reauthWithPasskey)}>{t('settings.reauthPasskey')}</Button>
      )}
      {hasPassword && (
        <form onSubmit={submit} className="space-y-3">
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
              maxLength={6}
              value={form.totp}
              onChange={(e) => setForm({ ...form, totp: e.target.value.replace(/\D/g, '') })}
              required
            />
          </Field>
          <Button type="submit" variant="secondary">
            {t('settings.reauthPassword')}
          </Button>
        </form>
      )}
      <ErrorMessage error={error} />
    </div>
  );
}
