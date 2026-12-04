import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LEGACY_MAX_CONTACTS,
  LEGACY_MAX_DAYS,
  LEGACY_MIN_DAYS,
  LEGACY_NOTE_MAX,
  LOCALES,
  localeInfo,
  type LegacyContact,
  type LegacyState,
  type Locale,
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
import { Select } from '../../components/ui/select.tsx';
import { ReauthPanel } from '../settings/ReauthPanel.tsx';

type Run = (fn: () => Promise<LegacyState>) => Promise<boolean>;

/** Digital legacy / dead man's switch (ADR 0039). Every change needs a re-auth. */
export function LegacyPage() {
  const { t } = useTranslation();
  const me = useMe();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: keys.legacy, queryFn: () => api.get<LegacyState>('/legacy') });
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<(() => Promise<LegacyState>) | null>(null);

  const run: Run = async (fn) => {
    setError(null);
    try {
      qc.setQueryData(keys.legacy, await fn());
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reauth_required') setPending(() => fn);
      else setError(e);
      return false;
    }
  };

  if (!me.data || !q.data) return <ErrorMessage error={q.error} />;
  const s = q.data;
  const { security } = me.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('legacy.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('legacy.intro')}</p>
      </div>
      <ErrorMessage error={error} />
      {pending && (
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
      <Switch s={s} run={run} />
      <Contacts s={s} run={run} />
    </div>
  );
}

function Switch({ s, run }: { s: LegacyState; run: Run }) {
  const { t } = useTranslation();
  const f = useFormat();
  const [days, setDays] = useState(String(s.inactivityDays));
  const [note, setNote] = useState(s.note);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setDays(String(s.inactivityDays));
    setNote(s.note);
  }, [s.inactivityDays, s.note]);

  const status = s.releasedAt ? 'released' : s.enabled ? 'armed' : 'off';
  const blocked = s.blockers.length > 0;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const ok = await run(() => api.put<LegacyState>('/legacy', { inactivityDays: Number(days), note }));
    setSaved(ok);
  };

  return (
    <Card data-testid="legacy-switch">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <CardTitle>{t('nav.legacy')}</CardTitle>
        <span className="text-sm font-medium" data-testid="legacy-status">
          {t(`legacy.status.${status}`)}
        </span>
      </div>
      <CardDescription>{t('legacy.how')}</CardDescription>
      <p className="mt-2 text-xs text-fg-muted">{t('legacy.mailNote')}</p>

      {blocked && !s.releasedAt && (
        <Alert tone="warn" className="mt-4">
          <strong className="block">{t('legacy.blockersTitle')}</strong>
          <ul className="mt-1 list-disc ps-5">
            {s.blockers.map((b) => (
              <li key={b}>{t(`legacy.blocker.${b}`)}</li>
            ))}
          </ul>
        </Alert>
      )}

      {s.releasedAt ? (
        <Alert tone="danger" className="mt-4">
          {t('legacy.released', { date: f.dateTime(s.releasedAt) })}
        </Alert>
      ) : (
        s.enabled && (
          <div className="mt-4 space-y-2 text-sm">
            <p>{t('legacy.armed', { date: f.date(s.releaseAt) })}</p>
            <p className="text-fg-muted">{t('legacy.lastActive', { date: f.dateTime(s.lastActiveAt) })}</p>
            <ul className="text-fg-muted">
              {s.warnAt.map((w) => (
                <li key={w.days}>
                  {t('legacy.warnAt', { days: w.days, date: f.date(w.at) })}
                  {w.sentAt !== null && <> · {t('legacy.warnSent', { date: f.dateTime(w.sentAt) })}</>}
                </li>
              ))}
            </ul>
          </div>
        )
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {s.releasedAt ? (
          <Button
            disabled={blocked}
            onClick={() => void run(() => api.put<LegacyState>('/legacy', { enabled: true }))}
          >
            {t('legacy.rearm')}
          </Button>
        ) : s.enabled ? (
          <Button
            variant="secondary"
            onClick={() => void run(() => api.put<LegacyState>('/legacy', { enabled: false }))}
          >
            {t('legacy.disable')}
          </Button>
        ) : (
          <Button
            disabled={blocked}
            onClick={() => void run(() => api.put<LegacyState>('/legacy', { enabled: true }))}
          >
            {t('legacy.enable')}
          </Button>
        )}
      </div>

      <form onSubmit={(e) => void save(e)} className="mt-6 space-y-4 border-t border-border pt-4">
        <Field label={t('legacy.period')} help={t('legacy.periodHelp')}>
          <Input
            type="number"
            inputMode="numeric"
            min={LEGACY_MIN_DAYS}
            max={LEGACY_MAX_DAYS}
            required
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </Field>
        <Field label={t('legacy.note')} help={t('legacy.noteHelp')}>
          <textarea
            className="min-h-24 w-full rounded-lg border border-border bg-surface p-2 text-sm"
            value={note}
            maxLength={LEGACY_NOTE_MAX}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="secondary">
            {t('legacy.save')}
          </Button>
          {saved && (
            <span className="text-sm text-ok" role="status">
              {t('legacy.saved')}
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}

function Contacts({ s, run }: { s: LegacyState; run: Run }) {
  const { t, i18n } = useTranslation();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [locale, setLocale] = useState<Locale>((i18n.language as Locale) ?? 'en');
  const [notEmailed, setNotEmailed] = useState(false);
  const full = s.contacts.length >= LEGACY_MAX_CONTACTS;

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setNotEmailed(false);
    let emailed = true;
    const ok = await run(async () => {
      const res = await api.post<LegacyState & { emailed: boolean }>('/legacy/contacts', {
        name,
        email,
        locale,
      });
      emailed = res.emailed;
      return res;
    });
    if (ok) {
      setName('');
      setEmail('');
      setNotEmailed(!emailed);
    }
  };

  return (
    <Card data-testid="legacy-contacts">
      <CardTitle>{t('legacy.contacts.title')}</CardTitle>
      <CardDescription>{t('legacy.contacts.intro')}</CardDescription>
      {notEmailed && (
        <Alert tone="warn" className="mt-3">
          {t('legacy.contacts.notEmailed')}
        </Alert>
      )}
      {s.contacts.length === 0 ? (
        <p className="mt-3 text-sm text-fg-muted">{t('legacy.contacts.empty')}</p>
      ) : (
        <ul className="mt-3 divide-y divide-border">
          {s.contacts.map((c) => (
            <ContactRow key={c.id} c={c} run={run} />
          ))}
        </ul>
      )}
      {full ? (
        <p className="mt-4 text-sm text-fg-muted">{t('legacy.contacts.limit')}</p>
      ) : (
        <form
          onSubmit={(e) => void add(e)}
          className="mt-4 grid gap-3 border-t border-border pt-4 sm:grid-cols-3"
        >
          <Field label={t('legacy.contacts.name')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
          </Field>
          <Field label={t('legacy.contacts.email')}>
            <Input
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              dir="ltr"
            />
          </Field>
          <Field label={t('legacy.contacts.language')}>
            <Select value={locale} onChange={(e) => setLocale(e.target.value as Locale)}>
              {LOCALES.map((l) => (
                <option key={l.code} value={l.code} lang={l.code}>
                  {l.nativeName}
                </option>
              ))}
            </Select>
          </Field>
          <div className="sm:col-span-3">
            <Button type="submit" disabled={!name.trim() || !email.trim()}>
              <UserPlus aria-hidden className="size-4" />
              {t('legacy.contacts.add')}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function ContactRow({ c, run }: { c: LegacyContact; run: Run }) {
  const { t } = useTranslation();
  const f = useFormat();
  const [code, setCode] = useState('');
  const [wrong, setWrong] = useState(false);

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setWrong(false);
    let verified = true;
    await run(async () => {
      const res = await api.post<LegacyState & { verified: boolean }>(`/legacy/contacts/${c.id}/verify`, {
        code,
      });
      verified = res.verified;
      return res;
    });
    if (verified) setCode('');
    else setWrong(true);
  };

  return (
    <li className="space-y-2 py-3" data-testid={`legacy-contact-${c.id}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <span className="font-medium">{c.name}</span>{' '}
          <span className="text-sm text-fg-muted" dir="ltr">
            {c.email}
          </span>{' '}
          <span className="text-xs text-fg-muted">· {localeInfo(c.locale)?.nativeName ?? c.locale}</span>
        </div>
        <span className={c.verifiedAt ? 'text-sm text-ok' : 'text-sm text-fg-muted'}>
          {c.verifiedAt
            ? t('legacy.contacts.verified', { date: f.date(c.verifiedAt) })
            : c.codePending
              ? t('legacy.contacts.pending')
              : t('legacy.contacts.unverified')}
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        {c.verifiedAt === null && c.codePending && (
          <form onSubmit={(e) => void verify(e)} className="flex items-end gap-2">
            <Field
              label={t('legacy.contacts.code')}
              error={wrong ? t('legacy.contacts.wrongCode') : undefined}
            >
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
                minLength={4}
                maxLength={20}
                autoComplete="off"
                dir="ltr"
                className="w-36 font-mono uppercase"
              />
            </Field>
            <Button type="submit" size="sm">
              {t('legacy.contacts.verify')}
            </Button>
          </form>
        )}
        {c.verifiedAt === null && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void run(() => api.post<LegacyState>(`/legacy/contacts/${c.id}/code`))}
          >
            {t('legacy.contacts.resend')}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void run(() => api.del<LegacyState>(`/legacy/contacts/${c.id}`))}
        >
          {t('legacy.contacts.remove')}
        </Button>
      </div>
    </li>
  );
}
