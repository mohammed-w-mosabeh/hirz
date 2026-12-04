import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { AtSign, Phone, RefreshCw, ShieldAlert, ShieldCheck, Trash2, UserRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { BreachList, BreachStatus, Identity, IdentityList, UserBreach } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Select } from '../../components/ui/select.tsx';
import { InfostealerSection } from './InfostealerSection.tsx';
import { HandleExposure } from './HandleExposure.tsx';
import { useProviderText } from '../../lib/providers.ts';

/** Identities & breaches (PLAN §2.2). */
export function IdentitiesPage() {
  const { t } = useTranslation();
  const providerText = useProviderText();
  const qc = useQueryClient();
  const [showResolved, setShowResolved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const identities = useQuery({
    queryKey: keys.identities,
    queryFn: () => api.get<IdentityList>('/identities'),
    // While a check is pending, poll so results appear without a reload.
    refetchInterval: (q) =>
      q.state.data?.identities.some((i) => i.monitor && !i.lastCheckedAt && !i.lastCheckError) ? 3000 : false,
  });
  const breaches = useQuery({
    queryKey: keys.breaches,
    queryFn: () => api.get<BreachList>('/breaches'),
    refetchInterval: () =>
      identities.data?.identities.some((i) => i.monitor && !i.lastCheckedAt && !i.lastCheckError)
        ? 3000
        : false,
  });

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: keys.identities }),
      qc.invalidateQueries({ queryKey: keys.breaches }),
      qc.invalidateQueries({ queryKey: keys.infostealer }),
    ]);
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e);
    }
  };

  const list = breaches.data?.breaches ?? [];
  const visible = list.filter((b) => showResolved || b.status !== 'resolved');
  const resolvedCount = list.length - list.filter((b) => b.status !== 'resolved').length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('identities.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('identities.intro')}</p>
      </div>
      {identities.data && !identities.data.checkProvider && (
        <Alert tone="info">
          {t('identities.noProvider')}{' '}
          <Link to="/settings/privacy" className="font-medium underline">
            {t('nav.privacy')}
          </Link>
        </Alert>
      )}
      {identities.data?.checkProvider && (
        <p className="text-sm text-fg-muted">
          {t('identities.providerNotice', { provider: providerText(identities.data.checkProvider) })}
        </p>
      )}
      <ErrorMessage error={error ?? identities.error ?? breaches.error} />

      <Card className="space-y-4">
        <CardTitle>{t('identities.emails')}</CardTitle>
        <AddIdentity onAdded={refresh} />
        {identities.data?.identities.length === 0 && (
          <p className="text-sm text-fg-muted">{t('identities.none')}</p>
        )}
        <ul className="divide-y divide-border">
          {identities.data?.identities.map((i) => (
            <IdentityRow
              key={i.id}
              identity={i}
              canCheck={!!identities.data?.checkProvider || !!identities.data?.stealerCheck}
              onCheck={() => act(() => api.post(`/identities/${i.id}/check`))}
              onToggle={() => act(() => api.patch(`/identities/${i.id}`, { monitor: !i.monitor }))}
              onRemove={() => act(() => api.del(`/identities/${i.id}`))}
            />
          ))}
        </ul>
      </Card>

      <section className="space-y-4" aria-labelledby="breaches-heading">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="breaches-heading" className="text-lg font-semibold">
            {t('breaches.title')}
          </h2>
          {resolvedCount > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setShowResolved(!showResolved)}>
              {t(showResolved ? 'breaches.hideResolved' : 'breaches.showResolved', { count: resolvedCount })}
            </Button>
          )}
        </div>
        {breaches.data && visible.length === 0 && (
          <Alert tone="ok">{t(list.length ? 'breaches.allResolved' : 'breaches.none')}</Alert>
        )}
        {visible.map((b) => (
          <BreachCard
            key={b.id}
            b={b}
            email={identities.data?.identities.find((i) => i.id === b.identityId)?.value}
            onStatus={(status) => act(() => api.patch(`/identity-breaches/${b.id}`, { status }))}
          />
        ))}
      </section>

      <InfostealerSection
        identities={identities.data?.identities ?? []}
        enabled={!!identities.data?.stealerCheck}
        act={act}
      />

      {(identities.data?.checkProvider === 'hibp_account' || identities.data?.stealerCheck) && (
        <p className="text-xs text-fg-muted">
          {t('identities.hibpAttribution')}{' '}
          <a
            className="underline"
            href="https://haveibeenpwned.com"
            target="_blank"
            rel="noreferrer noopener"
          >
            Have I Been Pwned
          </a>{' '}
          (
          <a
            className="underline"
            href="https://creativecommons.org/licenses/by/4.0/"
            target="_blank"
            rel="noreferrer noopener"
          >
            CC BY 4.0
          </a>
          )
        </p>
      )}
    </div>
  );
}

function AddIdentity({ onAdded }: { onAdded: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [type, setType] = useState<'email' | 'phone' | 'username'>('email');
  const [value, setValue] = useState('');
  const [error, setError] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.post('/identities', { type, value });
      setValue('');
      await onAdded();
    } catch (err) {
      setError(err);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-40">
          <Field label={t('identities.type')}>
            <Select value={type} onChange={(e) => setType(e.target.value as 'email' | 'phone' | 'username')}>
              <option value="email">{t('identities.typeEmail')}</option>
              <option value="phone">{t('identities.typePhone')}</option>
              <option value="username">{t('identities.typeUsername')}</option>
            </Select>
          </Field>
        </div>
        <div className="min-w-64 flex-1">
          <Field label={t(`identities.${type}`)} help={t(`identities.${type}Help`)}>
            <Input
              type={type === 'email' ? 'email' : type === 'phone' ? 'tel' : 'text'}
              dir="ltr"
              autoComplete={type === 'email' ? 'email' : type === 'phone' ? 'tel' : 'username'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              required
            />
          </Field>
        </div>
        <Button type="submit">{t('identities.add')}</Button>
      </div>
      <ErrorMessage error={error} />
    </form>
  );
}

function IdentityRow({
  identity: i,
  canCheck,
  onCheck,
  onToggle,
  onRemove,
}: {
  identity: Identity;
  canCheck: boolean;
  onCheck: () => void;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const fmt = useFormat();
  const err = i.lastCheckError;
  const errText =
    err &&
    (i18n.exists(`identities.checkError.${err}`)
      ? t(`identities.checkError.${err}`)
      : t('identities.checkError.other', { code: err }));
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      {i.type === 'phone' ? (
        <Phone aria-hidden className="size-4 text-fg-muted" />
      ) : i.type === 'username' ? (
        <UserRound aria-hidden className="size-4 text-fg-muted" />
      ) : (
        <AtSign aria-hidden className="size-4 text-fg-muted" />
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium" dir="ltr">
          {i.value}
        </p>
        {i.type === 'phone' ? (
          <p className="text-xs text-fg-muted">{t('identities.phoneNotChecked')}</p>
        ) : i.type === 'username' ? (
          <p className="text-xs text-fg-muted">{t('identities.usernameNote')}</p>
        ) : (
          <p className="text-xs text-fg-muted">
            {i.lastCheckedAt
              ? t('identities.lastChecked', { when: fmt.dateTime(i.lastCheckedAt) })
              : t('identities.neverChecked')}
            {' · '}
            {t('identities.openBreaches', { count: i.openBreaches })}
            {!i.monitor && ` · ${t('identities.paused')}`}
          </p>
        )}
        {errText && <p className="text-xs text-danger">{errText}</p>}
      </div>
      {i.type === 'email' && (
        <>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              role="switch"
              className="size-4 accent-brand-700"
              checked={i.monitor}
              onChange={onToggle}
            />
            {t('identities.monitor')}
          </label>
          <Button variant="secondary" size="sm" onClick={onCheck} disabled={!canCheck}>
            <RefreshCw aria-hidden className="size-4" />
            {t('identities.checkNow')}
          </Button>
        </>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={onRemove}
        aria-label={t('identities.remove', { value: i.value })}
      >
        <Trash2 aria-hidden className="size-4" />
      </Button>
      {i.type === 'username' && <HandleExposure identity={i} />}
    </li>
  );
}

function BreachCard({
  b,
  email,
  onStatus,
}: {
  b: UserBreach;
  email: string | undefined;
  onStatus: (s: BreachStatus) => void;
}) {
  const { t } = useTranslation();
  const providerText = useProviderText();
  const fmt = useFormat();
  const { breach } = b;
  const tone =
    b.status === 'resolved' ? 'text-ok' : b.status === 'acknowledged' ? 'text-warn' : 'text-danger';
  return (
    <Card className="space-y-4" data-breach={breach.name}>
      <div className="flex flex-wrap items-start gap-3">
        {b.status === 'resolved' ? (
          <ShieldCheck aria-hidden className={`size-5 ${tone}`} />
        ) : (
          <ShieldAlert aria-hidden className={`size-5 ${tone}`} />
        )}
        <div className="min-w-0 flex-1">
          <CardTitle>{breach.title}</CardTitle>
          <CardDescription>
            {[
              breach.domain && (
                <span key="d" dir="ltr">
                  {breach.domain}
                </span>
              ),
              breach.breachDate && (
                <span key="bd">
                  {t('breaches.breachDate', { date: fmt.date(Date.parse(breach.breachDate)) })}
                </span>
              ),
              breach.pwnCount !== null && (
                <span key="pc">{t('breaches.pwnCount', { count: breach.pwnCount })}</span>
              ),
              email && (
                <span key="e" dir="ltr">
                  {email}
                </span>
              ),
            ]
              .filter(Boolean)
              .flatMap((el, idx) => (idx ? [' · ', el] : [el]))}
          </CardDescription>
        </div>
        <span className={`rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium ${tone}`}>
          {t(`breaches.status.${b.status}`)}
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {breach.flags.verified === false && <Badge>{t('breaches.flag.unverified')}</Badge>}
        {breach.flags.sensitive && <Badge>{t('breaches.flag.sensitive')}</Badge>}
        {breach.flags.fabricated && <Badge>{t('breaches.flag.fabricated')}</Badge>}
        {breach.flags.stealerLog && <Badge>{t('breaches.flag.stealerLog')}</Badge>}
      </div>

      {breach.detailed ? (
        <div className="space-y-1">
          <h3 className="text-sm font-medium">{t('breaches.dataClasses')}</h3>
          {/* Data class names come from the provider in English. */}
          <ul className="flex flex-wrap gap-1.5" lang="en" dir="ltr">
            {breach.dataClasses.map((c) => (
              <li key={c} className="rounded-md border border-border px-2 py-0.5 text-xs">
                {c}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">{t('breaches.notDetailed')}</p>
      )}
      {breach.description && (
        <p className="text-sm text-fg-muted" lang="en" dir="auto">
          {breach.description}
        </p>
      )}

      {b.status !== 'resolved' && (
        <div className="space-y-3 rounded-xl bg-surface-muted p-4">
          <h3 className="font-medium">{t('breaches.whatToDo')}</h3>
          {b.playbooks.map((p) => (
            <div key={p.key} className="space-y-1">
              <p className="text-sm font-medium">
                {t(`playbooks.${p.key}.title`)}{' '}
                <span className="font-normal text-fg-muted">
                  {t('breaches.effort', { minutes: p.effortMinutes })}
                </span>
              </p>
              <ol className="list-decimal space-y-1 ps-5 text-sm">
                {p.steps.map((s) => (
                  <li key={s}>{t(`playbooks.${p.key}.steps.${s}`)}</li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {b.status === 'open' && (
          <Button variant="secondary" size="sm" onClick={() => onStatus('acknowledged')}>
            {t('breaches.acknowledge')}
          </Button>
        )}
        {b.status !== 'resolved' ? (
          <Button size="sm" onClick={() => onStatus('resolved')}>
            {t('breaches.resolve')}
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => onStatus('open')}>
            {t('breaches.reopen')}
          </Button>
        )}
        <details className="ms-auto text-xs text-fg-muted">
          <summary className="cursor-pointer">{t('breaches.history')}</summary>
          <ul className="mt-1 space-y-0.5">
            {b.history.map((h) => (
              <li key={`${h.status}-${h.at}`}>
                {fmt.dateTime(h.at)} — {t(`breaches.status.${h.status}`)}
              </li>
            ))}
            <li>{t('breaches.foundVia', { provider: providerText(b.provider) })}</li>
          </ul>
        </details>
      </div>
    </Card>
  );
}

const Badge = ({ children }: { children: string }) => (
  <span className="rounded-full border border-warn/40 bg-warn-bg px-2 py-0.5 text-xs text-warn">
    {children}
  </span>
);
