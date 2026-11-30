import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Download, Fingerprint, KeyRound } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { handleSchema, type Locale, type MeResponse, type SetupStatus } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { changeLocale } from '../../lib/i18n.ts';
import { keys, useMe, useStatus } from '../../lib/queries.ts';
import { passkeysAvailable, createPasskey } from '../../lib/webauthn.ts';
import { cn } from '../../lib/utils.ts';
import { BrandMark } from '../../components/BrandMark.tsx';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { PreferencesBar } from '../../components/PreferencesBar.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { TotpEnrollment } from '../auth/TotpEnrollment.tsx';

type Step = 1 | 2 | 3 | 4;
const STEP_KEYS = ['setup.stepLanguage', 'setup.stepAccount', 'setup.stepSignIn', 'setup.stepKey'] as const;

function resumeStep(me: MeResponse | null | undefined): Step {
  if (!me) return 1;
  const hasCredential = me.security.passkeys.length > 0 || me.security.totpEnabled;
  return hasCredential ? 4 : 3;
}

export function SetupWizard() {
  const { t } = useTranslation();
  const status = useStatus();
  const me = useMe();
  const [step, setStep] = useState<Step>(1);
  const resumed = useRef(false);

  // Resume a half-finished setup once, on first load (e.g. after a reload). Later profile refreshes
  // must not skip steps the user is still looking at.
  useEffect(() => {
    if (!me.isSuccess || resumed.current) return;
    resumed.current = true;
    setStep((s) => Math.max(s, resumeStep(me.data)) as Step);
  }, [me.isSuccess, me.data]);

  return (
    <div className="min-h-dvh px-4 py-8">
      <div className="mx-auto max-w-xl space-y-6">
        <header className="flex items-center justify-between">
          <BrandMark />
          <PreferencesBar signedIn={!!me.data} />
        </header>
        <div>
          <h1 className="text-2xl font-semibold">{t('setup.title')}</h1>
          <p className="mt-1 text-sm text-fg-muted">{t('common.tagline')}</p>
        </div>
        <ol className="grid grid-cols-4 gap-2" aria-label={t('setup.steps', { current: step, total: 4 })}>
          {STEP_KEYS.map((k, i) => (
            <li key={k} aria-current={step === i + 1 ? 'step' : undefined} className="space-y-1">
              <div className={cn('h-1.5 rounded-full', i + 1 <= step ? 'bg-brand-600' : 'bg-border')} />
              <span className={cn('block text-xs', i + 1 === step ? 'font-medium text-fg' : 'text-fg-muted')}>
                {t(k)}
              </span>
            </li>
          ))}
        </ol>
        <Card>
          {step === 1 && <LanguageStep onNext={() => setStep(2)} />}
          {step === 2 && <AccountStep onNext={() => setStep(3)} />}
          {step === 3 && <SignInStep status={status.data} onNext={() => setStep(4)} />}
          {step === 4 && status.data && <KeyStep status={status.data} />}
        </Card>
      </div>
    </div>
  );
}

export function LanguageStep({ onNext }: { onNext: () => void }) {
  const { t, i18n } = useTranslation();
  const options: { value: Locale; label: string }[] = [
    { value: 'ar', label: 'العربية' },
    { value: 'en', label: 'English' },
  ];
  return (
    <div className="space-y-4">
      <CardTitle>{t('setup.stepLanguage')}</CardTitle>
      <CardDescription>{t('setup.languageIntro')}</CardDescription>
      <div role="radiogroup" aria-label={t('common.language')} className="grid grid-cols-2 gap-3">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            lang={o.value}
            aria-checked={i18n.language === o.value}
            onClick={() => void changeLocale(o.value)}
            className={cn(
              'rounded-xl border p-4 text-lg font-medium cursor-pointer',
              i18n.language === o.value
                ? 'border-brand-600 bg-brand-50 dark:bg-brand-800/30'
                : 'border-border hover:bg-surface-muted',
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
      <Button onClick={onNext}>{t('common.continue')}</Button>
    </div>
  );
}

function AccountStep({ onNext }: { onNext: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [form, setForm] = useState({ setupCode: '', displayName: '', handle: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const handleOk = handleSchema.safeParse(form.handle).success;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/setup', {
        ...form,
        locale: i18n.language,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      await qc.invalidateQueries({ queryKey: keys.me });
      await qc.invalidateQueries({ queryKey: keys.status });
      onNext();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <CardTitle>{t('setup.stepAccount')}</CardTitle>
      <CardDescription>{t('setup.accountIntro')}</CardDescription>
      <Field label={t('setup.setupCode')} help={<span dir="auto">{t('setup.setupCodeHelp')}</span>}>
        <Input
          dir="ltr"
          autoComplete="off"
          value={form.setupCode}
          onChange={(e) => setForm({ ...form, setupCode: e.target.value })}
          required
        />
      </Field>
      <Field label={t('setup.displayName')}>
        <Input
          autoComplete="name"
          value={form.displayName}
          onChange={(e) => setForm({ ...form, displayName: e.target.value })}
          required
          maxLength={80}
        />
      </Field>
      <Field
        label={t('setup.handle')}
        help={t('setup.handleHelp')}
        error={form.handle && !handleOk ? t('setup.handleInvalid') : undefined}
      >
        <Input
          dir="ltr"
          autoComplete="username"
          value={form.handle}
          onChange={(e) => setForm({ ...form, handle: e.target.value.toLowerCase() })}
          required
        />
      </Field>
      <ErrorMessage error={error} />
      <Button type="submit" disabled={busy || !handleOk || !form.setupCode || !form.displayName}>
        {t('common.continue')}
      </Button>
    </form>
  );
}

export function SignInStep({ status, onNext }: { status: SetupStatus | undefined; onNext: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canPasskey = passkeysAvailable() && status?.secureContext !== false;
  const [method, setMethod] = useState<'passkey' | 'password'>(canPasskey ? 'passkey' : 'password');
  const [error, setError] = useState<unknown>(null);
  const [created, setCreated] = useState<{ prfSupported: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const done = async () => {
    await qc.invalidateQueries({ queryKey: keys.me });
    await qc.invalidateQueries({ queryKey: keys.status });
  };

  const passkey = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await createPasskey();
      setCreated(r);
      await done();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <CardTitle>{t('setup.stepSignIn')}</CardTitle>
      <CardDescription>{t('setup.methodIntro')}</CardDescription>
      {!canPasskey && <Alert tone="warn">{t('setup.insecureContext')}</Alert>}
      <div role="radiogroup" aria-label={t('setup.methodIntro')} className="grid gap-3">
        {(
          [
            {
              id: 'passkey',
              icon: Fingerprint,
              title: 'setup.methodPasskey',
              desc: 'setup.methodPasskeyDesc',
              disabled: !canPasskey,
            },
            {
              id: 'password',
              icon: KeyRound,
              title: 'setup.methodPassword',
              desc: 'setup.methodPasswordDesc',
              disabled: false,
            },
          ] as const
        ).map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={method === m.id}
            disabled={m.disabled || !!created}
            onClick={() => setMethod(m.id)}
            className={cn(
              'flex gap-3 rounded-xl border p-4 text-start cursor-pointer disabled:cursor-not-allowed disabled:opacity-50',
              method === m.id
                ? 'border-brand-600 bg-brand-50 dark:bg-brand-800/30'
                : 'border-border hover:bg-surface-muted',
            )}
          >
            <m.icon aria-hidden className="mt-0.5 size-5 shrink-0 text-brand-700 dark:text-brand-500" />
            <span>
              <span className="block font-medium">{t(m.title)}</span>
              <span className="block text-sm text-fg-muted">{t(m.desc)}</span>
            </span>
          </button>
        ))}
      </div>

      {method === 'passkey' && !created && (
        <>
          <ErrorMessage error={error} />
          <Button size="lg" onClick={passkey} disabled={busy}>
            <Fingerprint aria-hidden className="size-5" />
            {t('setup.createPasskey')}
          </Button>
        </>
      )}
      {created && (
        <div className="space-y-3">
          <Alert tone="ok">{t('setup.passkeyCreated')}</Alert>
          <Alert tone={created.prfSupported ? 'ok' : 'info'}>
            {t(created.prfSupported ? 'setup.prfSupported' : 'setup.prfUnsupported')}
          </Alert>
          <Button onClick={onNext}>{t('common.continue')}</Button>
        </div>
      )}
      {method === 'password' && (
        <TotpEnrollment
          onDone={async () => {
            await done();
            onNext();
          }}
        />
      )}
    </div>
  );
}

function KeyStep({ status }: { status: SetupStatus }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [key, setKey] = useState<string | null>(null);
  const [lastSix, setLastSix] = useState('');
  const [ack, setAck] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (status.masterKeyGenerated && !status.masterKeyBackupConfirmed) {
      api.get<{ masterKey: string }>('/setup/master-key').then((r) => setKey(r.masterKey), setError);
    }
  }, [status.masterKeyGenerated, status.masterKeyBackupConfirmed]);

  const mismatch = !!key && lastSix.length === 6 && lastSix !== key.slice(-6);
  const ready = ack && (!status.masterKeyGenerated || (!!key && lastSix === key.slice(-6)));

  const download = () => {
    if (!key) return;
    const blob = new Blob([`Hirz master key\n${status.publicUrl}\n\n${key}\n`], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'hirz-master-key.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/setup/confirm-key-backup', { acknowledged: true, ...(key ? { lastSix } : {}) });
      setKey(null);
      await qc.invalidateQueries({ queryKey: keys.status });
      await qc.invalidateQueries({ queryKey: keys.me });
      await navigate({ to: '/' });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <CardTitle>{t('setup.stepKey')}</CardTitle>
      <CardDescription>{t('setup.keyIntro')}</CardDescription>
      {status.masterKeyGenerated ? (
        <>
          <Alert tone="warn">{t('setup.keyWarning')}</Alert>
          {key && (
            <div className="space-y-2">
              <code
                dir="ltr"
                data-testid="master-key"
                className="block break-all rounded-lg bg-surface-muted p-3 font-mono text-sm"
              >
                {key}
              </code>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={async () => {
                    await navigator.clipboard.writeText(key);
                    setCopied(true);
                  }}
                >
                  {copied ? (
                    <Check aria-hidden className="size-4" />
                  ) : (
                    <Copy aria-hidden className="size-4" />
                  )}
                  {t(copied ? 'common.copied' : 'common.copy')}
                </Button>
                <Button variant="secondary" size="sm" onClick={download}>
                  <Download aria-hidden className="size-4" />
                  {t('common.download')}
                </Button>
              </div>
            </div>
          )}
          <Field
            label={t('setup.keyConfirmLabel')}
            error={mismatch ? t('setup.keyConfirmMismatch') : undefined}
          >
            <Input
              dir="ltr"
              autoComplete="off"
              maxLength={6}
              value={lastSix}
              onChange={(e) => setLastSix(e.target.value.trim())}
            />
          </Field>
        </>
      ) : (
        <Alert tone="info">{t('setup.keyProvided')}</Alert>
      )}
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-brand-700"
          checked={ack}
          onChange={(e) => setAck(e.target.checked)}
        />
        <span>{t('setup.keyAcknowledge')}</span>
      </label>
      <ErrorMessage error={error} />
      <Button type="submit" size="lg" disabled={!ready || busy}>
        {t('setup.finish')}
      </Button>
    </form>
  );
}
