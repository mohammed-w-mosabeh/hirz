import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { QrCode } from '../../components/QrCode.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';

/** Set a password, then enroll and verify a TOTP authenticator. Calls onDone when both succeed. */
export function TotpEnrollment({ onDone }: { onDone: (r: { setupComplete?: boolean }) => void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [enroll, setEnroll] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const tooShort = password.length > 0 && password.length < 12;

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < 12) return;
    setBusy(true);
    setError(null);
    try {
      await api.put('/auth/password', { password });
      setEnroll(await api.post('/auth/totp/enroll'));
      setPassword('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(await api.post<{ setupComplete?: boolean }>('/auth/totp/verify', { code }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!enroll) {
    return (
      <form onSubmit={submitPassword} className="space-y-4">
        <Field
          label={t('setup.password')}
          help={t('setup.passwordHelp')}
          error={tooShort ? t('setup.passwordTooShort') : undefined}
        >
          <Input
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={12}
          />
        </Field>
        <ErrorMessage error={error} />
        <Button type="submit" disabled={busy || password.length < 12}>
          {t('common.continue')}
        </Button>
      </form>
    );
  }

  return (
    <form onSubmit={submitCode} className="space-y-4">
      <p className="text-sm text-fg-muted">{t('setup.totpIntro')}</p>
      <div className="flex justify-center">
        <QrCode value={enroll.otpauthUrl} label={t('setup.totpIntro')} />
      </div>
      <div className="space-y-1">
        <p className="text-xs text-fg-muted">{t('setup.totpSecret')}</p>
        <code
          dir="ltr"
          className="block break-all rounded-lg bg-surface-muted p-2 text-center font-mono text-sm tracking-widest"
        >
          {enroll.secret}
        </code>
      </div>
      <Field label={t('setup.totpCode')}>
        <Input
          dir="ltr"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          required
        />
      </Field>
      <ErrorMessage error={error} />
      <Button type="submit" disabled={busy || code.length !== 6}>
        {t('common.continue')}
      </Button>
    </form>
  );
}
