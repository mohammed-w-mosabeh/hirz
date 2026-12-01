import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ACCOUNT_STATUSES,
  TIERS,
  TWOFA_METHODS,
  type Account,
  type AccountUpdate,
  type Identity,
  type Tier,
  type TwofaMethod,
} from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { householdQuery } from '../../lib/queries.ts';
import { useFormat } from '../../lib/format.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Select } from '../../components/ui/select.tsx';

const Check = ({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) => (
  <label className="flex items-center gap-2 text-sm">
    <input
      type="checkbox"
      className="size-4 accent-brand-700"
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
    {label}
  </label>
);

/** Inline account editor. Only changed fields are sent. */
export function AccountEditor({
  account: a,
  identities,
  onDone,
  onCancel,
}: {
  account: Account;
  identities: Identity[];
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [label, setLabel] = useState(a.label);
  const [tier, setTier] = useState<Tier | 'auto'>(a.tierSource === 'auto' ? 'auto' : a.tier);
  const [methods, setMethods] = useState<TwofaMethod[]>(a.twofaMethods);
  const [smsFallback, setSmsFallback] = useState(a.smsFallback);
  const [twofaPhoneId, setTwofaPhoneId] = useState(a.twofaPhoneId ?? '');
  const [identityId, setIdentityId] = useState(a.identityId ?? '');
  const [recovery, setRecovery] = useState(a.recovery);
  const [codesLocation, setCodesLocation] = useState(a.codesLocation);
  const [notes, setNotes] = useState(a.notes);
  const [status, setStatus] = useState(a.status);
  const [shared, setShared] = useState(a.shared);
  const household = useQuery(householdQuery).data?.household;
  const [error, setError] = useState<unknown>(null);

  const emails = identities.filter((i) => i.type === 'email');
  const phones = identities.filter((i) => i.type === 'phone');
  // Methods the vault already shows can't be unticked here.
  const fromVault = new Set(a.effectiveMethods.filter((m) => !a.twofaMethods.includes(m)));
  const usesSms = methods.includes('sms') || smsFallback;

  const save = async (extra: Partial<AccountUpdate> = {}) => {
    setError(null);
    const body: AccountUpdate = { ...extra };
    if (label !== a.label) body.label = label;
    if (tier !== (a.tierSource === 'auto' ? 'auto' : a.tier)) body.tier = tier === 'auto' ? null : tier;
    if (methods.join() !== a.twofaMethods.join()) body.twofaMethods = methods;
    if (smsFallback !== a.smsFallback) body.smsFallback = smsFallback;
    if ((twofaPhoneId || null) !== a.twofaPhoneId) body.twofaPhoneId = twofaPhoneId || null;
    if ((identityId || null) !== a.identityId) body.identityId = identityId || null;
    if (JSON.stringify(recovery) !== JSON.stringify(a.recovery)) body.recovery = recovery;
    if (codesLocation !== a.codesLocation) body.codesLocation = codesLocation;
    if (notes !== a.notes) body.notes = notes;
    if (status !== a.status) body.status = status;
    if (shared !== a.shared) body.shared = shared;
    try {
      await api.patch(`/accounts/${a.id}`, body);
      await onDone();
    } catch (e) {
      setError(e);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save();
  };
  const remove = async () => {
    setError(null);
    try {
      await api.del(`/accounts/${a.id}`);
      await onDone();
    } catch (e) {
      setError(e);
    }
  };

  const idOptions = (list: Identity[]) => [
    <option key="" value="">
      {t('accounts.editor.none')}
    </option>,
    ...list.map((i) => (
      <option key={i.id} value={i.id}>
        {i.label ? `${i.label} — ${i.value}` : i.value}
      </option>
    )),
  ];

  return (
    <form onSubmit={submit} className="space-y-5 rounded-xl bg-surface-muted p-4" aria-label={a.label}>
      <p className="font-medium" dir="ltr">
        {a.domain}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('accounts.editor.label')}>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} required />
        </Field>
        <Field
          label={t('accounts.editor.tier')}
          help={t('accounts.editor.tierHelp', { tier: t(`accounts.tier.${a.suggestedTier}`) })}
        >
          <Select value={tier} onChange={(e) => setTier(e.target.value as Tier | 'auto')}>
            <option value="auto">
              {t('accounts.editor.tierAuto', { tier: t(`accounts.tier.${a.suggestedTier}`) })}
            </option>
            {TIERS.map((x) => (
              <option key={x} value={x}>
                {t(`accounts.tier.${x}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('accounts.editor.identity')}>
          <Select value={identityId} onChange={(e) => setIdentityId(e.target.value)}>
            {idOptions(identities)}
          </Select>
        </Field>
        <Field label={t('accounts.editor.status')}>
          <Select value={status} onChange={(e) => setStatus(e.target.value as Account['status'])}>
            {ACCOUNT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`accounts.status.${s}`)}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('accounts.editor.methods')}</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {TWOFA_METHODS.map((m) => (
            <Check
              key={m}
              label={t(`accounts.method.${m}`)}
              checked={methods.includes(m) || fromVault.has(m)}
              disabled={fromVault.has(m)}
              onChange={(v) => setMethods(v ? [...methods, m] : methods.filter((x) => x !== m))}
            />
          ))}
        </div>
        {fromVault.size > 0 && <p className="text-xs text-fg-muted">{t('accounts.editor.fromVault')}</p>}
        <Check label={t('accounts.editor.smsFallback')} checked={smsFallback} onChange={setSmsFallback} />
        {(household || a.shared) && (
          <Check
            label={t('accounts.editor.shared', { household: household?.name ?? '' })}
            checked={shared}
            onChange={setShared}
          />
        )}
        {usesSms && (
          <div className="max-w-sm">
            <Field
              label={t('accounts.editor.smsPhone')}
              help={phones.length ? undefined : t('accounts.editor.addPhone')}
            >
              <Select value={twofaPhoneId} onChange={(e) => setTwofaPhoneId(e.target.value)}>
                {idOptions(phones)}
              </Select>
            </Field>
          </div>
        )}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">{t('accounts.editor.recovery')}</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('accounts.editor.recoveryEmail')}>
            <Select
              value={recovery.emailIdentityId ?? ''}
              onChange={(e) => setRecovery({ ...recovery, emailIdentityId: e.target.value || null })}
            >
              {idOptions(emails)}
            </Select>
          </Field>
          <Field label={t('accounts.editor.recoveryPhone')}>
            <Select
              value={recovery.phoneIdentityId ?? ''}
              onChange={(e) => setRecovery({ ...recovery, phoneIdentityId: e.target.value || null })}
            >
              {idOptions(phones)}
            </Select>
          </Field>
        </div>
        <Check
          label={t('accounts.editor.verified')}
          checked={recovery.verified}
          onChange={(v) => setRecovery({ ...recovery, verified: v })}
        />
        <Check
          label={t('accounts.editor.codesStored')}
          checked={recovery.codesStored}
          onChange={(v) => setRecovery({ ...recovery, codesStored: v })}
        />
        {recovery.codesStored && (
          <div className="max-w-sm">
            <Field label={t('accounts.editor.codesLocation')} help={t('accounts.editor.codesLocationHelp')}>
              <Input
                value={codesLocation}
                onChange={(e) => setCodesLocation(e.target.value)}
                maxLength={120}
              />
            </Field>
          </div>
        )}
      </fieldset>

      <Field label={t('accounts.editor.notes')} help={t('accounts.editor.notesHelp')}>
        <textarea
          className="min-h-20 w-full rounded-lg border border-border bg-surface p-3 text-sm text-fg focus-visible:outline-2 focus-visible:outline-ring"
          value={notes}
          maxLength={2000}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Field>

      {(a.site.twofa?.documentation || a.site.passkeys?.documentation) && (
        <div className="flex flex-wrap gap-4 text-sm">
          {a.site.twofa?.documentation && (
            <a
              className="underline"
              href={a.site.twofa.documentation}
              target="_blank"
              rel="noreferrer noopener"
            >
              {t('accounts.openSecurityPage')}
            </a>
          )}
          {a.site.passkeys?.documentation && (
            <a
              className="underline"
              href={a.site.passkeys.documentation}
              target="_blank"
              rel="noreferrer noopener"
            >
              {t('accounts.openPasskeyPage')}
            </a>
          )}
        </div>
      )}
      {a.site.deletion && (status === 'dormant' || a.status === 'dormant') && (
        <p className="text-sm" data-deletion>
          {t(`accounts.deletion.${a.site.deletion.difficulty}`)}{' '}
          {a.site.deletion.byEmail && t('accounts.deletion.byEmail')}{' '}
          {a.site.deletion.url && (
            <a className="underline" href={a.site.deletion.url} target="_blank" rel="noreferrer noopener">
              {t('accounts.deletion.open')}
            </a>
          )}
        </p>
      )}
      {a.knownBreaches.length > 0 && (
        <div className="text-sm">
          <p className="font-medium text-danger">
            {t('accounts.knownBreaches', { count: a.knownBreaches.length })}
          </p>
          <ul className="list-disc ps-5 text-fg-muted">
            {a.knownBreaches.map((b) => (
              <li key={b.name} lang="en" dir="auto">
                {b.title}
                {b.breachDate && ` (${fmt.date(Date.parse(b.breachDate))})`}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ErrorMessage error={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit">{t('common.save')}</Button>
        <Button variant="secondary" onClick={() => void save({ reviewed: true })}>
          {t('accounts.editor.markReviewed')}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <span className="ms-auto text-xs text-fg-muted">
          {a.lastReviewedAt
            ? t('accounts.editor.lastReviewed', { when: fmt.date(a.lastReviewedAt) })
            : t('accounts.editor.neverReviewed')}
        </span>
        <Button variant="ghost" onClick={() => void remove()}>
          {t('accounts.editor.remove')}
        </Button>
      </div>
    </form>
  );
}
