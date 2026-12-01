import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, ExternalLink, FileText, ShieldCheck } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BROKER_LAWS,
  BROKER_REGIONS,
  CA_DROP_URL,
  DEFAULT_LAW,
  brokerLetter,
  type Broker,
  type BrokerLaw,
  type BrokerList,
  type BrokerRegion,
  type BrokerRequest,
  type BrokerRequestList,
  type IdentityList,
} from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys, useMe } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Select } from '../../components/ui/select.tsx';

/** Who the letter is for: a listed broker or a company the user names. */
interface Target {
  brokerKey?: string;
  name: string;
  website: string | null;
  email: string | null;
  rightsUrl: string | null;
  law: BrokerLaw;
  curated: boolean;
}

/** Data brokers: find, write a deletion letter, track the answer (PLAN §2.9, ADR 0033). */
export function BrokersPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const reqs = useQuery({
    queryKey: keys.brokerRequests,
    queryFn: () => api.get<BrokerRequestList>('/broker-requests'),
  });
  const guarded = async (fn: () => Promise<BrokerRequestList | unknown>) => {
    setError(null);
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'requests' in r) qc.setQueryData(keys.brokerRequests, r);
      else await qc.invalidateQueries({ queryKey: keys.brokerRequests });
      await qc.invalidateQueries({ queryKey: keys.findings });
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('brokers.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('brokers.intro')}</p>
      </div>
      <Alert tone="info">
        {t('brokers.drop')}{' '}
        <a href={CA_DROP_URL} target="_blank" rel="noopener noreferrer" className="underline">
          {t('brokers.dropLink')}
        </a>
      </Alert>
      <ErrorMessage error={error ?? reqs.error} />
      {target && (
        <LetterPanel
          target={target}
          onClose={() => setTarget(null)}
          onSent={async (law) => {
            const ok = await guarded(() =>
              api.post<BrokerRequestList>(
                '/broker-requests',
                target.brokerKey
                  ? { brokerKey: target.brokerKey, law }
                  : {
                      custom: { name: target.name, ...(target.website ? { website: target.website } : {}) },
                      law,
                    },
              ),
            );
            if (ok) setTarget(null);
          }}
        />
      )}
      <Requests requests={reqs.data?.requests ?? []} guarded={guarded} />
      <FindBroker onPick={setTarget} />
    </div>
  );
}

function Requests({
  requests,
  guarded,
}: {
  requests: BrokerRequest[];
  guarded: (fn: () => Promise<unknown>) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const patch = (id: string, body: object) => guarded(() => api.patch(`/broker-requests/${id}`, body));
  return (
    <Card className="space-y-3">
      <CardTitle>{t('brokers.requests')}</CardTitle>
      {requests.length === 0 && <p className="text-sm text-fg-muted">{t('brokers.noRequests')}</p>}
      <ul className="divide-y divide-border">
        {requests.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-3 py-3" data-request={r.brokerName}>
            <div className="min-w-0 flex-1">
              <p className="font-medium" dir="auto">
                {r.brokerName}
              </p>
              <p className="text-xs text-fg-muted">
                {t(`brokers.law.${r.law}`)} · {t(`brokers.status.${r.status}`)} ·{' '}
                {t('brokers.sentOn', { date: fmt.date(r.sentAt) })}
                {r.status === 'sent' &&
                  (r.overdue ? (
                    <span className="text-warn">{` · ${t('brokers.overdue', { date: fmt.date(r.followUpAt) })}`}</span>
                  ) : (
                    ` · ${t('brokers.dueOn', { date: fmt.date(r.followUpAt) })}`
                  ))}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {r.status === 'sent' && (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void patch(r.id, { status: 'confirmed' })}
                  >
                    {t('brokers.markConfirmed')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void patch(r.id, { status: 'refused' })}>
                    {t('brokers.markRefused')}
                  </Button>
                </>
              )}
              {(r.overdue || r.status === 'refused') && (
                <Button size="sm" variant="ghost" onClick={() => void patch(r.id, { resent: true })}>
                  {t('brokers.resend')}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void guarded(() => api.del(`/broker-requests/${r.id}`))}
              >
                {t('brokers.remove')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function FindBroker({ onPick }: { onPick: (t: Target) => void }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [region, setRegion] = useState<BrokerRegion>('uk');
  const [q, setQ] = useState('');
  const [customName, setCustomName] = useState('');
  const [customSite, setCustomSite] = useState('');
  const query = useQuery({
    queryKey: [...keys.brokers, region, q.trim()],
    queryFn: () =>
      api.get<BrokerList>(
        `/brokers?region=${region}&limit=50${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`,
      ),
  });
  const list = query.data;
  const pick = (b: Broker) =>
    onPick({
      brokerKey: b.key,
      name: b.name,
      website: b.website,
      email: b.email,
      rightsUrl: b.rightsUrl,
      law: DEFAULT_LAW[b.region],
      curated: b.source === 'curated',
    });
  const custom = (e: FormEvent) => {
    e.preventDefault();
    onPick({
      name: customName.trim(),
      website: customSite.trim() || null,
      email: null,
      rightsUrl: null,
      law: DEFAULT_LAW[region],
      curated: true,
    });
    setCustomName('');
    setCustomSite('');
  };
  return (
    <Card className="space-y-4">
      <CardTitle>{t('brokers.find')}</CardTitle>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('brokers.region')}>
          <Select value={region} onChange={(e) => setRegion(e.target.value as BrokerRegion)}>
            {BROKER_REGIONS.map((r) => (
              <option key={r} value={r}>
                {t(`brokers.regions.${r}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('brokers.search')}>
          <Input type="search" value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} />
        </Field>
      </div>
      {region === 'us' && list && !list.registry.count && (
        <Alert tone="info">{t('brokers.registryOff')}</Alert>
      )}
      {region === 'us' && list?.registry.syncedAt && (
        <p className="text-xs text-fg-muted">
          {t('brokers.registryInfo', { count: list.registry.count, date: fmt.date(list.registry.syncedAt) })}
        </p>
      )}
      {list && list.brokers.length === 0 && <p className="text-sm text-fg-muted">{t('brokers.none')}</p>}
      {list && list.brokers.length > 0 && (
        <>
          <p className="text-xs text-fg-muted">
            {t('brokers.results', { shown: list.brokers.length, total: list.total })}
          </p>
          <ul className="max-h-96 divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {list.brokers.map((b) => (
              <li
                key={b.key}
                className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm"
                data-broker={b.key}
              >
                <Building2 aria-hidden className="size-4 text-fg-muted" />
                <span className="min-w-0 flex-1">
                  <span className="font-medium" dir="auto">
                    {b.name}
                  </span>
                  {b.dba && <span className="text-fg-muted" dir="auto">{` (${b.dba})`}</span>}
                  {b.website && (
                    <span className="block truncate text-xs text-fg-muted" dir="ltr">
                      {b.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                    </span>
                  )}
                </span>
                {(b.rightsUrl ?? b.website) && (
                  <a
                    href={(b.rightsUrl ?? b.website)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs underline"
                  >
                    {t('brokers.privacyPage')}
                    <ExternalLink aria-hidden className="size-3" />
                  </a>
                )}
                <Button size="sm" variant="secondary" onClick={() => pick(b)}>
                  {t('brokers.write')}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <form onSubmit={custom} className="space-y-2">
        <p className="text-sm">{t('brokers.notListed')}</p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-48 flex-1">
            <Field label={t('brokers.custom.name')}>
              <Input
                value={customName}
                maxLength={200}
                onChange={(e) => setCustomName(e.target.value)}
                required
              />
            </Field>
          </div>
          <div className="min-w-48 flex-1">
            <Field label={t('brokers.custom.website')}>
              <Input
                value={customSite}
                maxLength={200}
                dir="ltr"
                onChange={(e) => setCustomSite(e.target.value)}
              />
            </Field>
          </div>
          <Button type="submit" variant="secondary">
            {t('brokers.custom.start')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Builds the letter locally; nothing typed here is sent to the server. */
function LetterPanel({
  target,
  onClose,
  onSent,
}: {
  target: Target;
  onClose: () => void;
  onSent: (law: BrokerLaw) => Promise<void>;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const ids = useQuery({ queryKey: keys.identities, queryFn: () => api.get<IdentityList>('/identities') });
  const firstEmail = ids.data?.identities.find((i) => i.type === 'email')?.value ?? '';
  const [law, setLaw] = useState<BrokerLaw>(target.law);
  const [name, setName] = useState(me.data?.user.displayName ?? '');
  const [email, setEmail] = useState<string | null>(null);
  const [extra, setExtra] = useState('');
  const [copied, setCopied] = useState(false);
  const personEmail = email ?? firstEmail;
  const letter = useMemo(
    () => brokerLetter(law, target.name, { name: name.trim(), email: personEmail.trim(), extra }, new Date()),
    [law, target.name, name, personEmail, extra],
  );
  const ready = name.trim() !== '' && /@/.test(personEmail);
  const mailto = target.email
    ? `mailto:${encodeURIComponent(target.email)}?subject=${encodeURIComponent(letter.subject)}&body=${encodeURIComponent(letter.body)}`
    : null;
  return (
    <Card className="space-y-4 border-brand-600" data-letter={target.name}>
      <div className="flex items-start gap-2">
        <FileText aria-hidden className="mt-1 size-5 text-brand-700 dark:text-brand-500" />
        <CardTitle className="flex-1" dir="auto">
          {t('brokers.letter.title', { name: target.name })}
        </CardTitle>
      </div>
      <p className="flex gap-2 text-sm text-fg-muted">
        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
        {t('brokers.private')}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('brokers.letter.law')}>
          <Select value={law} onChange={(e) => setLaw(e.target.value as BrokerLaw)}>
            {BROKER_LAWS.map((l) => (
              <option key={l} value={l}>
                {t(`brokers.law.${l}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('brokers.letter.name')}>
          <Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label={t('brokers.letter.email')}>
          <Input
            type="email"
            dir="ltr"
            value={personEmail}
            maxLength={254}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </Field>
        <div className="space-y-1.5">
          <p className="text-sm font-medium">{t('brokers.letter.to')}</p>
          <p className="text-sm" dir="ltr">
            {target.email ? (
              <code>{target.email}</code>
            ) : (target.rightsUrl ?? target.website) ? (
              <a
                href={(target.rightsUrl ?? target.website)!}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {(target.rightsUrl ?? target.website)!.replace(/^https?:\/\//, '')}
              </a>
            ) : (
              '—'
            )}
          </p>
          <p className="text-xs text-fg-muted">
            {target.curated || !target.email ? t('brokers.letter.toCurated') : t('brokers.letter.toHelp')}
          </p>
        </div>
      </div>
      <Field label={t('brokers.letter.extra')} help={t('brokers.letter.extraHint')}>
        <textarea
          className="min-h-20 w-full rounded-lg border border-border bg-surface p-2 text-sm"
          value={extra}
          maxLength={1000}
          onChange={(e) => setExtra(e.target.value)}
        />
      </Field>
      <Field label={t('brokers.letter.text')}>
        <textarea
          readOnly
          dir="ltr"
          data-testid="letter-text"
          className="min-h-72 w-full rounded-lg border border-border bg-surface-muted p-2 font-mono text-xs"
          value={`Subject: ${letter.subject}\n\n${letter.body}`}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={!ready}
          onClick={() =>
            void navigator.clipboard
              ?.writeText(`${letter.subject}\n\n${letter.body}`)
              .then(() => setCopied(true))
          }
        >
          {copied ? t('brokers.letter.copied') : t('brokers.letter.copy')}
        </Button>
        {mailto && ready && (
          <a
            href={mailto}
            className="inline-flex h-10 items-center rounded-lg border border-border px-4 text-sm font-medium hover:bg-surface-muted"
          >
            {t('brokers.letter.openEmail')}
          </a>
        )}
        <Button disabled={!ready} onClick={() => void onSent(law)}>
          {t('brokers.letter.sent')}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {t('brokers.letter.cancel')}
        </Button>
      </div>
    </Card>
  );
}
