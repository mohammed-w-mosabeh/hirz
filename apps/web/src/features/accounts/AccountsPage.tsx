import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Circle, MinusCircle, Pencil, ShieldAlert, UserRound } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { TIERS, type Account, type AccountList, type IdentityList, type Tier } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Select } from '../../components/ui/select.tsx';
import { AccountEditor } from './AccountEditor.tsx';
import { DrillsSection } from './DrillsSection.tsx';
import { KeysSection } from './KeysSection.tsx';
import { SpofSection } from './SpofSection.tsx';
import { BlastSection } from './BlastSection.tsx';
import { CompartmentsSection } from './CompartmentsSection.tsx';
import { HistoryImport } from './HistoryImport.tsx';
import { TierBadge } from './TierBadge.tsx';

/** Account inventory (PLAN §2.3, ADR 0013). */
export function AccountsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const accounts = useQuery({ queryKey: keys.accounts, queryFn: () => api.get<AccountList>('/accounts') });
  const identities = useQuery({
    queryKey: keys.identities,
    queryFn: () => api.get<IdentityList>('/identities'),
  });
  const [tier, setTier] = useState<Tier | 'all'>('all');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [showDeleted, setShowDeleted] = useState(false);

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: keys.accounts }),
      qc.invalidateQueries({ queryKey: keys.spof }),
      qc.invalidateQueries({ queryKey: keys.drills }),
    ]);

  const all = accounts.data?.accounts ?? [];
  const live = all.filter((a) => a.status !== 'deleted');
  const critical = live.filter((a) => a.tier === 'critical');
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all
      .filter((a) => showDeleted || a.status !== 'deleted')
      .filter((a) => tier === 'all' || a.tier === tier)
      .filter((a) => !q || a.domain.includes(q) || a.label.toLowerCase().includes(q))
      .sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || a.label.localeCompare(b.label));
  }, [all, tier, query, showDeleted]);
  const ids = identities.data?.identities ?? [];
  const ds = accounts.data?.datasets;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('accounts.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('accounts.intro')}</p>
      </div>
      <ErrorMessage error={accounts.error ?? identities.error} />

      {accounts.data && all.length === 0 && <Alert tone="info">{t('accounts.empty')}</Alert>}

      {critical.length > 0 && (
        <Card className="space-y-4" aria-labelledby="critical-heading">
          <div>
            <CardTitle id="critical-heading">{t('accounts.critical.title')}</CardTitle>
            <CardDescription>{t('accounts.critical.intro')}</CardDescription>
          </div>
          <ul className="divide-y divide-border">
            {critical.map((a) => (
              <CriticalRow key={a.id} a={a} onEdit={() => setEditing(a.id)} />
            ))}
          </ul>
        </Card>
      )}

      <SpofSection accounts={live} identities={ids} />

      {live.length > 0 && (
        <BlastSection version={live.map((a) => a.updatedAt).join() + ids.map((i) => i.id).join()} />
      )}

      {live.length > 0 && (
        <CompartmentsSection
          version={live.map((a) => a.updatedAt).join() + ids.map((i) => i.id).join()}
          identities={ids}
        />
      )}

      {accounts.data && <KeysSection accounts={live} onChanged={refresh} />}

      {critical.length > 0 && <DrillsSection accounts={live} identities={ids} onChanged={refresh} />}

      <Card className="space-y-4">
        <CardTitle>{t('accounts.all.title', { count: live.length })}</CardTitle>
        <AddAccount onAdded={refresh} />
        <HistoryImport known={new Set(live.map((a) => a.domain))} identities={ids} onAdded={refresh} />
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-44">
            <Field label={t('accounts.filter.tier')}>
              <Select value={tier} onChange={(e) => setTier(e.target.value as Tier | 'all')}>
                <option value="all">{t('accounts.filter.allTiers')}</option>
                {TIERS.map((x) => (
                  <option key={x} value={x}>
                    {t(`accounts.tier.${x}`)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="min-w-48 flex-1">
            <Field label={t('accounts.filter.search')}>
              <Input type="search" dir="ltr" value={query} onChange={(e) => setQuery(e.target.value)} />
            </Field>
          </div>
          {all.length !== live.length && (
            <Button variant="ghost" size="sm" onClick={() => setShowDeleted(!showDeleted)}>
              {t(showDeleted ? 'accounts.hideDeleted' : 'accounts.showDeleted', {
                count: all.length - live.length,
              })}
            </Button>
          )}
        </div>
        <ul className="divide-y divide-border">
          {visible.map((a) =>
            editing === a.id ? (
              <li key={a.id} className="py-3">
                <AccountEditor
                  account={a}
                  identities={ids}
                  onDone={async () => {
                    setEditing(null);
                    await refresh();
                  }}
                  onCancel={() => setEditing(null)}
                />
              </li>
            ) : (
              <AccountRow key={a.id} a={a} onEdit={() => setEditing(a.id)} />
            ),
          )}
        </ul>
      </Card>

      {(ds?.twofaSyncedAt || ds?.passkeysSyncedAt) && (
        <p className="text-xs text-fg-muted">
          {t('accounts.attribution')}{' '}
          <a className="underline" href="https://2fa.directory/" target="_blank" rel="noreferrer noopener">
            2FA Directory
          </a>
          {' · '}
          <a
            className="underline"
            href="https://passkeys.2fa.directory/"
            target="_blank"
            rel="noreferrer noopener"
          >
            Passkeys Directory
          </a>{' '}
          (MIT · CC BY 4.0)
        </p>
      )}
    </div>
  );
}

function AddAccount({ onAdded }: { onAdded: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [domain, setDomain] = useState('');
  const [error, setError] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.post('/accounts', { domain });
      setDomain('');
      await onAdded();
    } catch (err) {
      setError(err);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-64 flex-1">
          <Field label={t('accounts.add.domain')} help={t('accounts.add.help')}>
            <Input
              dir="ltr"
              inputMode="url"
              placeholder="example.com"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              required
            />
          </Field>
        </div>
        <Button type="submit">{t('accounts.add.submit')}</Button>
      </div>
      <ErrorMessage error={error} />
    </form>
  );
}

function AccountRow({ a, onEdit }: { a: Account; onEdit: () => void }) {
  const { t } = useTranslation();
  const hints: string[] = [];
  if (a.site.passkeys && !a.effectiveMethods.includes('passkey')) hints.push(t('accounts.hint.passkey'));
  if (a.site.twofa?.methods.length && a.effectiveMethods.length === 0) hints.push(t('accounts.hint.twofa'));
  return (
    <li className="flex flex-wrap items-center gap-3 py-3" data-account={a.domain}>
      <UserRound aria-hidden className="size-4 text-fg-muted" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">
          <span dir="ltr">{a.label}</span>
          {a.label !== a.domain && (
            <span className="ms-2 text-sm font-normal text-fg-muted" dir="ltr">
              {a.domain}
            </span>
          )}
        </p>
        <p className="text-xs text-fg-muted">
          {a.effectiveMethods.length
            ? a.effectiveMethods.map((m) => t(`accounts.method.${m}`)).join(' · ')
            : t('accounts.noTwofa')}
          {a.smsFallback && ` · ${t('accounts.smsFallbackShort')}`}
          {!a.inVault && a.source === 'import' && ` · ${t('accounts.notInVault')}`}
          {a.status !== 'active' && ` · ${t(`accounts.status.${a.status}`)}`}
        </p>
        {hints.map((h) => (
          <p key={h} className="text-xs text-brand-700 dark:text-brand-100">
            {h}
          </p>
        ))}
        {a.knownBreaches.length > 0 && (
          <p className="flex items-center gap-1 text-xs text-danger">
            <ShieldAlert aria-hidden className="size-3.5" />
            {t('accounts.knownBreaches', { count: a.knownBreaches.length })}
          </p>
        )}
      </div>
      <TierBadge tier={a.tier} />
      <Button variant="ghost" size="sm" onClick={onEdit} aria-label={t('accounts.edit', { name: a.label })}>
        <Pencil aria-hidden className="size-4" />
      </Button>
    </li>
  );
}

function CriticalRow({ a, onEdit }: { a: Account; onEdit: () => void }) {
  const { t } = useTranslation();
  const items = a.hardening ?? [];
  const done = items.filter((x) => x.state !== 'todo').length;
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 font-medium" dir="ltr">
          {a.label}
        </p>
        <span className="text-sm text-fg-muted">
          {t('accounts.critical.progress', { done, total: items.length })}
        </span>
        <Button variant="ghost" size="sm" onClick={onEdit} aria-label={t('accounts.edit', { name: a.label })}>
          <Pencil aria-hidden className="size-4" />
        </Button>
      </div>
      <ul className="grid gap-1 sm:grid-cols-2">
        {items.map(({ item, state }) => (
          <li key={item} className="flex items-start gap-2 text-sm">
            {state === 'done' ? (
              <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
            ) : state === 'na' ? (
              <MinusCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
            ) : (
              <Circle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
            )}
            <span>
              {t(`accounts.check.${item}`)}
              <span className="sr-only"> — {t(`accounts.checkState.${state}`)}</span>
              {state === 'na' && (
                <span className="block text-xs text-fg-muted">{t(`accounts.checkNa.${item}`)}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {a.site.twofa?.documentation && (
        <a
          className="text-sm underline"
          href={a.site.twofa.documentation}
          target="_blank"
          rel="noreferrer noopener"
        >
          {t('accounts.openSecurityPage')}
        </a>
      )}
    </li>
  );
}
