import { useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { handleSchema, type InvitePreview } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { keys, useMe, useStatus } from '../../lib/queries.ts';
import { BrandMark } from '../../components/BrandMark.tsx';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { PreferencesBar } from '../../components/PreferencesBar.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { LanguageStep, SignInStep } from '../setup/SetupWizard.tsx';

type Step = 'language' | 'account' | 'signin';

/** Invite acceptance (ADR 0019): new users create an account and a credential; signed-in users join. */
export function JoinPage() {
  const { t } = useTranslation();
  const { token } = useParams({ from: '/join/$token' });
  const me = useMe();
  const status = useStatus();
  const navigate = useNavigate();
  const preview = useQuery({
    queryKey: ['invite', token],
    queryFn: () => api.get<InvitePreview>(`/invites/${token}`),
    retry: false,
  });
  const [step, setStep] = useState<Step>('language');
  const finish = () => void navigate({ to: '/family' });
  // A signed-in user without a credential is our own half-finished invitee: continue onboarding.
  // Decided once, on first load: creating a passkey during onboarding must not switch modes.
  const [mode, setMode] = useState<'existing' | 'new' | null>(null);
  useEffect(() => {
    if (mode !== null || !me.isFetched) return;
    const hasCredential = !!me.data && (me.data.security.passkeys.length > 0 || me.data.security.totpEnabled);
    setMode(hasCredential ? 'existing' : 'new');
  }, [mode, me.isFetched, me.data]);

  return (
    <div className="min-h-dvh px-4 py-8">
      <div className="mx-auto max-w-xl space-y-6">
        <header className="flex items-center justify-between">
          <BrandMark />
          <PreferencesBar signedIn={!!me.data} />
        </header>
        <h1 className="text-2xl font-semibold">{t('family.join.title')}</h1>
        {preview.isError && <Alert tone="danger">{t('family.join.invalid')}</Alert>}
        {preview.data && (
          <Card>
            <p className="mb-4" data-testid="invite-preview">
              {t('family.join.intro', {
                inviter: preview.data.invitedBy,
                household: preview.data.householdName,
                role: t(`family.role.${preview.data.role}`),
              })}
            </p>
            {mode === null ? null : mode === 'existing' ? (
              <ExistingUserJoin token={token} preview={preview.data} onDone={finish} />
            ) : step === 'language' ? (
              <LanguageStep onNext={() => setStep('account')} />
            ) : step === 'account' ? (
              <NewAccount token={token} preview={preview.data} onNext={() => setStep('signin')} />
            ) : (
              <SignInStep status={status.data} onNext={finish} />
            )}
          </Card>
        )}
      </div>
    </div>
  );
}

function DependentNotice({ ack, setAck }: { ack: boolean; setAck: (v: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      <Alert tone="warn">{t('family.join.dependentNotice')}</Alert>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-brand-700"
          checked={ack}
          onChange={(e) => setAck(e.target.checked)}
        />
        <span>{t('family.join.dependentAck')}</span>
      </label>
    </div>
  );
}

function ExistingUserJoin({
  token,
  preview,
  onDone,
}: {
  token: string;
  preview: InvitePreview;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [ack, setAck] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const dependent = preview.role === 'dependent';
  const join = async () => {
    setError(null);
    try {
      await api.post(`/invites/${token}/accept`, dependent ? { acknowledgeDependent: ack } : {});
      await qc.invalidateQueries({ queryKey: keys.household });
      onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="space-y-4">
      <CardDescription>{t('family.join.existing')}</CardDescription>
      {dependent && <DependentNotice ack={ack} setAck={setAck} />}
      <ErrorMessage error={error} />
      <Button onClick={() => void join()} disabled={dependent && !ack}>
        {t('family.join.accept')}
      </Button>
    </div>
  );
}

function NewAccount({
  token,
  preview,
  onNext,
}: {
  token: string;
  preview: InvitePreview;
  onNext: () => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [form, setForm] = useState({ displayName: preview.nameHint ?? '', handle: '' });
  const [ack, setAck] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const handleOk = handleSchema.safeParse(form.handle).success;
  const dependent = preview.role === 'dependent';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`/invites/${token}/accept`, {
        ...form,
        locale: i18n.language,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(dependent ? { acknowledgeDependent: ack } : {}),
      });
      await qc.invalidateQueries({ queryKey: keys.me });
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
      <CardDescription>{t('family.join.accountIntro')}</CardDescription>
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
      {dependent && <DependentNotice ack={ack} setAck={setAck} />}
      <ErrorMessage error={error} />
      <Button type="submit" disabled={busy || !handleOk || !form.displayName || (dependent && !ack)}>
        {t('common.continue')}
      </Button>
    </form>
  );
}
