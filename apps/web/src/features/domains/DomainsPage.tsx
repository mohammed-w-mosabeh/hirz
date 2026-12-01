import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CheckCircle2, CircleAlert, CircleHelp, Globe, RefreshCw, Trash2, XCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Domain, DomainChecks, DomainList, LookalikeHit } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';

/** Owned domains and their DNS checks (PLAN §2.7, ADR 0025). */
export function DomainsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({ queryKey: keys.domains, queryFn: () => api.get<DomainList>('/domains') });
  const guarded = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: keys.domains });
    } catch (e) {
      setError(e);
    }
  };
  const list = q.data;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('domains.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('domains.intro')}</p>
      </div>
      <ErrorMessage error={error ?? q.error} />
      {list && !list.checksEnabled && (
        <Alert tone="warn">
          {t('domains.checksOff')}{' '}
          <Link to="/settings/privacy" className="underline">
            {t('nav.privacy')}
          </Link>
        </Alert>
      )}
      {list?.domains.map((d) => (
        <DomainCard key={d.id} d={d} guarded={guarded} />
      ))}
      {list && <AddDomain first={list.domains.length === 0} guarded={guarded} />}
      <ProviderWatch />
    </div>
  );
}

function AddDomain({
  first,
  guarded,
}: {
  first: boolean;
  guarded: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void guarded(async () => {
      await api.post('/domains', { name: name.trim() });
      setName('');
    });
  };
  return (
    <Card className="space-y-3">
      <CardTitle>{t(first ? 'domains.add.firstTitle' : 'domains.add.title')}</CardTitle>
      <CardDescription>{t('domains.add.intro')}</CardDescription>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <div className="min-w-60 flex-1">
          <Field label={t('domains.add.name')} help={t('domains.add.help')}>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              dir="ltr"
              maxLength={253}
              required
            />
          </Field>
        </div>
        <Button type="submit" size="sm">
          {t('domains.add.submit')}
        </Button>
      </form>
    </Card>
  );
}

type Verdict = 'ok' | 'warn' | 'bad' | 'unknown';
const ICON = { ok: CheckCircle2, warn: CircleAlert, bad: XCircle, unknown: CircleHelp } as const;
const TONE = { ok: 'text-ok', warn: 'text-warn', bad: 'text-danger', unknown: 'text-fg-muted' } as const;

/** One row per check, in the order a person would fix them. */
function verdicts(
  c: DomainChecks,
  name: string,
  date: (ms: number) => string,
): { key: string; v: Verdict; params?: Record<string, string> }[] {
  const failed = (what: string) => c.errors.includes(what);
  const rows: { key: string; v: Verdict; params?: Record<string, string> }[] = [];
  const w = c.web;
  const now = Date.now();
  const DAY = 86_400_000;
  if (w?.rdap) {
    const exp = w.rdap.expiresAt;
    rows.push(
      exp === null
        ? { key: 'expiry.unknown', v: 'unknown' }
        : {
            key: 'expiry.date',
            v: exp - now <= 7 * DAY ? 'bad' : exp - now <= 30 * DAY ? 'warn' : 'ok',
            params: { date: date(exp) },
          },
    );
    if (w.rdap.transferLock !== null)
      rows.push({
        key: w.rdap.transferLock ? 'lock.on' : 'lock.off',
        v: w.rdap.transferLock ? 'ok' : 'warn',
      });
  }
  for (const t of w?.tls ?? [])
    rows.push(
      !t.valid
        ? { key: 'tls.invalid', v: 'bad', params: { host: t.host, error: t.error ?? '' } }
        : {
            key: 'tls.valid',
            v: t.validTo !== null && t.validTo - now <= 14 * DAY ? 'warn' : 'ok',
            params: {
              host: t.host,
              date: t.validTo !== null ? date(t.validTo) : '?',
              protocol: t.protocol ?? '',
            },
          },
    );
  if (w && w.hsts !== null)
    rows.push({ key: w.hsts ? 'hsts.ok' : 'hsts.missing', v: w.hsts ? 'ok' : 'warn' });
  if (w && w.securityTxt !== null)
    rows.push({
      key: w.securityTxt ? 'securityTxt.ok' : 'securityTxt.missing',
      v: w.securityTxt ? 'ok' : 'unknown',
    });
  rows.push({
    key: c.dangling.length ? 'dangling.bad' : 'dangling.ok',
    v: c.dangling.length ? 'bad' : 'ok',
    params: { hosts: c.dangling.join(', ') },
  });
  rows.push(
    failed(`TXT ${name}`)
      ? { key: 'spf.unknown', v: 'unknown' }
      : {
          key: `spf.${c.spf.status}`,
          v:
            c.spf.status === 'ok' || c.spf.status === 'softfail'
              ? 'ok'
              : c.spf.status === 'missing'
                ? 'bad'
                : 'warn',
        },
  );
  rows.push(
    failed(`TXT _dmarc.${name}`)
      ? { key: 'dmarc.unknown', v: 'unknown' }
      : {
          key: `dmarc.${c.dmarc.status}`,
          v:
            c.dmarc.status === 'reject' || c.dmarc.status === 'quarantine'
              ? 'ok'
              : c.dmarc.status === 'missing'
                ? 'bad'
                : 'warn',
        },
  );
  if (c.mail) {
    rows.push(
      c.dkim.found.length
        ? { key: 'dkim.found', v: 'ok', params: { selectors: c.dkim.found.join(', ') } }
        : {
            key: c.dkim.userSelectors ? 'dkim.missing' : 'dkim.unknown',
            v: c.dkim.userSelectors ? 'warn' : 'unknown',
          },
    );
    const mode = w?.mtaStsMode ?? null;
    rows.push(
      !c.mtaSts
        ? { key: 'mtaSts.missing', v: 'warn' }
        : mode === 'missing' || mode === 'none'
          ? { key: `mtaSts.policy_${mode}`, v: 'warn' }
          : { key: mode ? `mtaSts.${mode}` : 'mtaSts.ok', v: 'ok' },
    );
    rows.push({ key: c.tlsRpt ? 'tlsRpt.ok' : 'tlsRpt.missing', v: c.tlsRpt ? 'ok' : 'warn' });
  } else {
    rows.push({ key: 'noMail', v: 'ok' });
  }
  rows.push({
    key: c.dnssec === null ? 'dnssec.unknown' : c.dnssec ? 'dnssec.ok' : 'dnssec.off',
    v: c.dnssec === null ? 'unknown' : c.dnssec ? 'ok' : 'warn',
  });
  rows.push({ key: c.caa ? 'caa.ok' : 'caa.missing', v: c.caa ? 'ok' : 'warn' });
  return rows;
}

function DomainCard({ d, guarded }: { d: Domain; guarded: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [selectors, setSelectors] = useState(d.dkimSelectors.join(', '));
  const [subs, setSubs] = useState(d.subdomains.join(', '));
  const c = d.checks;
  const split = (s: string) => s.split(/[\s,]+/).filter(Boolean);
  return (
    <Card className="space-y-4" data-domain={d.name}>
      <div className="flex flex-wrap items-start gap-2">
        <Globe aria-hidden className="mt-1 size-5 text-brand-700 dark:text-brand-500" />
        <div className="flex-1">
          <CardTitle dir="ltr" className="text-start">
            {d.name}
          </CardTitle>
          <p className="text-xs text-fg-muted">
            {t(d.ownerType === 'household' ? 'network.ownerHousehold' : 'network.ownerUser')}
            {c && <> · {t('domains.checked', { when: fmt.dateTime(c.at) })}</>}
          </p>
        </div>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void guarded(() => api.post(`/domains/${d.id}/check`))}
        >
          <RefreshCw aria-hidden className="size-4" />
          {t('domains.checkNow')}
        </Button>
        {d.canManage && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('domains.remove', { name: d.name })}
            onClick={() => void guarded(() => api.del(`/domains/${d.id}`))}
          >
            <Trash2 aria-hidden className="size-4" />
          </Button>
        )}
      </div>
      {!c ? (
        <p className="text-sm text-fg-muted">{t('domains.notChecked')}</p>
      ) : !c.resolves ? (
        <Alert tone="warn">{t('domains.notDelegated')}</Alert>
      ) : (
        <ul className="space-y-1 text-sm" aria-label={t('domains.results')}>
          {verdicts(c, d.name, fmt.date).map(({ key, v, params }) => {
            const Icon = ICON[v];
            return (
              <li key={key} className="flex gap-2" data-check={key}>
                <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${TONE[v]}`} />
                <span>{t(`domains.check.${key}`, params ?? {})}</span>
              </li>
            );
          })}
        </ul>
      )}
      {c?.spf.record && (
        <details className="text-xs text-fg-muted">
          <summary>{t('domains.records')}</summary>
          <code dir="ltr" className="mt-1 block break-all">
            {c.spf.record}
          </code>
          {c.dmarc.record && (
            <code dir="ltr" className="mt-1 block break-all">
              {c.dmarc.record}
            </code>
          )}
        </details>
      )}
      <Lookalikes id={d.id} />
      {d.canManage && (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void guarded(() =>
              api.patch(`/domains/${d.id}`, { dkimSelectors: split(selectors), subdomains: split(subs) }),
            );
          }}
        >
          <Field label={t('domains.selectors')} help={t('domains.selectorsHelp')}>
            <Input value={selectors} onChange={(e) => setSelectors(e.target.value)} dir="ltr" />
          </Field>
          <Field label={t('domains.subdomains')} help={t('domains.subdomainsHelp', { name: d.name })}>
            <Input value={subs} onChange={(e) => setSubs(e.target.value)} dir="ltr" />
          </Field>
          <div>
            <Button type="submit" size="sm" variant="secondary">
              {t('domains.save')}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function HitList({ hits }: { hits: LookalikeHit[] }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  return (
    <ul className="space-y-1 text-xs" data-lookalikes>
      {hits.map((h) => (
        <li key={h.id} className="flex flex-wrap gap-x-2">
          <span dir="ltr" className="font-medium">
            {h.candidate}
          </span>
          <span className="text-fg-muted">
            {t(`domains.lookalikes.technique.${h.technique}`)} ·{' '}
            {[h.hasA ? t('domains.lookalikes.web') : null, h.hasMx ? t('domains.lookalikes.mail') : null]
              .filter(Boolean)
              .join(', ')}{' '}
            · {t('domains.lookalikes.since', { when: fmt.date(h.firstSeen) })}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Lookalikes({ id }: { id: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: [...keys.domains, id, 'lookalikes'],
    queryFn: () => api.get<{ hits: LookalikeHit[]; enabled: boolean }>(`/domains/${id}/lookalikes`),
    enabled: open,
  });
  return (
    <details className="text-sm" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer font-medium">{t('domains.lookalikes.title')}</summary>
      <div className="mt-2 space-y-2">
        {q.data && !q.data.enabled && <p className="text-xs text-fg-muted">{t('domains.lookalikes.off')}</p>}
        {q.data?.enabled && q.data.hits.length === 0 && (
          <p className="text-xs text-ok">{t('domains.lookalikes.none')}</p>
        )}
        {q.data && q.data.hits.length > 0 && <HitList hits={q.data.hits} />}
      </div>
    </details>
  );
}

function ProviderWatch() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ['lookalikes', 'providers'] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get<{ enabled: boolean; targets: string[]; hits: LookalikeHit[]; providerOn: boolean }>(
        '/lookalikes/providers',
      ),
  });
  const w = q.data;
  if (!w) return null;
  return (
    <Card className="space-y-3" data-provider-watch>
      <CardTitle>{t('domains.watch.title')}</CardTitle>
      <CardDescription>{t('domains.watch.intro')}</CardDescription>
      {!w.providerOn && <p className="text-xs text-fg-muted">{t('domains.lookalikes.off')}</p>}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={w.enabled}
          onChange={async (e) => {
            await api.put('/lookalikes/providers', { enabled: e.target.checked });
            await qc.invalidateQueries({ queryKey: key });
          }}
        />
        {t('domains.watch.toggle')}
      </label>
      {w.enabled && (
        <p className="text-xs text-fg-muted">
          {w.targets.length ? (
            <>
              {t('domains.watch.targets')} <span dir="ltr">{w.targets.join(', ')}</span>
            </>
          ) : (
            t('domains.watch.noTargets')
          )}
        </p>
      )}
      {w.hits.length > 0 && <HitList hits={w.hits} />}
    </Card>
  );
}
