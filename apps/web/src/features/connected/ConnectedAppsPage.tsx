import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ExternalLink, KeyRound, Link2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { PLATFORM_DEFS, type ConnectedApps, type GithubCheck, type PlatformStatus } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';

/** Guided review of apps connected to sign-in platforms (PLAN §2.9, ADR 0032). */
export function ConnectedAppsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({
    queryKey: keys.connectedApps,
    queryFn: () => api.get<ConnectedApps>('/connected-apps'),
  });
  const review = async (p: PlatformStatus['platform'], body: { removed?: number; kept?: number }) => {
    setError(null);
    try {
      qc.setQueryData(keys.connectedApps, await api.put<ConnectedApps>(`/connected-apps/${p}/review`, body));
      await qc.invalidateQueries({ queryKey: keys.findings });
    } catch (e) {
      setError(e);
    }
  };
  const list = q.data;
  // Platforms you use first, due ones on top.
  const platforms = [...(list?.platforms ?? [])].sort(
    (a, b) => Number(b.due) - Number(a.due) || Number(b.hasAccount) - Number(a.hasAccount),
  );
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('connectedApps.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('connectedApps.intro')}</p>
      </div>
      <ErrorMessage error={error ?? q.error} />
      {list && <p className="text-sm text-fg-muted">{t('connectedApps.lookFor')}</p>}
      {platforms.map((p) => (
        <PlatformCard key={p.platform} p={p} onReview={(b) => review(p.platform, b)} />
      ))}
      {list && <GithubKeys enabled={list.githubCheck} />}
    </div>
  );
}

function PlatformCard({
  p,
  onReview,
}: {
  p: PlatformStatus;
  onReview: (b: { removed?: number; kept?: number }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const def = PLATFORM_DEFS[p.platform];
  const [removed, setRemoved] = useState('');
  const [kept, setKept] = useState('');
  const num = (s: string) => (s.trim() === '' ? undefined : Math.max(0, Math.min(1000, Number(s) || 0)));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void onReview({ removed: num(removed), kept: num(kept) }).then(() => {
      setRemoved('');
      setKept('');
    });
  };
  return (
    <Card className="space-y-3" data-platform={p.platform}>
      <div className="flex flex-wrap items-start gap-3">
        <Link2 aria-hidden className="mt-1 size-5 text-fg-muted" />
        <div className="min-w-0 flex-1">
          <CardTitle>{def.name}</CardTitle>
          <CardDescription>
            {!p.hasAccount && !p.reviewedAt
              ? t('connectedApps.noAccount', { name: def.name })
              : p.reviewedAt
                ? t('connectedApps.reviewed', { date: fmt.date(p.reviewedAt) })
                : t('connectedApps.never')}
            {p.reviewedAt &&
              p.removed !== null &&
              ` · ${t('connectedApps.result', { removed: p.removed, kept: p.kept ?? 0 })}`}
          </CardDescription>
        </div>
        {p.due && (
          <span className="rounded-full bg-warn-bg px-2 py-0.5 text-xs text-warn">
            {t('connectedApps.due')}
          </span>
        )}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {def.links.map((l) => (
          <li key={l.url}>
            <a
              href={l.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 underline"
            >
              {t(`connectedApps.links.${l.key}`)}
              <ExternalLink aria-hidden className="size-3.5" />
            </a>
          </li>
        ))}
      </ul>
      {(p.hasAccount || p.reviewedAt) && (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
          <div className="w-32">
            <Field label={t('connectedApps.removed')}>
              <Input
                type="number"
                min={0}
                max={1000}
                value={removed}
                onChange={(e) => setRemoved(e.target.value)}
              />
            </Field>
          </div>
          <div className="w-32">
            <Field label={t('connectedApps.kept')}>
              <Input
                type="number"
                min={0}
                max={1000}
                value={kept}
                onChange={(e) => setKept(e.target.value)}
              />
            </Field>
          </div>
          <Button type="submit" variant={p.due ? 'primary' : 'secondary'}>
            {t('connectedApps.markReviewed')}
          </Button>
        </form>
      )}
    </Card>
  );
}

function GithubKeys({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<GithubCheck | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      setResult(await api.post<GithubCheck>('/connected-apps/github/check', { token: token.trim() }));
    } catch (err) {
      setError(err);
    } finally {
      setToken(''); // never keep it around in the page
      setBusy(false);
    }
  };
  return (
    <Card className="space-y-3" data-github-check>
      <div>
        <CardTitle>{t('connectedApps.github.title')}</CardTitle>
        <CardDescription>{t('connectedApps.github.intro')}</CardDescription>
      </div>
      {!enabled ? (
        <Alert tone="info">
          {t('connectedApps.github.off')}{' '}
          <Link to="/settings/privacy" className="underline">
            {t('nav.privacy')}
          </Link>
        </Alert>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <Field label={t('connectedApps.github.token')} help={t('connectedApps.github.help')}>
              <Input
                type="password"
                autoComplete="off"
                dir="ltr"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                required
              />
            </Field>
          </div>
          <Button type="submit" disabled={busy}>
            {t('connectedApps.github.run')}
          </Button>
        </form>
      )}
      <ErrorMessage error={error} />
      {result && (
        <div className="space-y-2" data-github-result>
          <h3 className="text-sm font-medium" dir="auto">
            {t('connectedApps.github.account', { login: result.login })}
          </h3>
          {result.keys.length === 0 && <p className="text-sm">{t('connectedApps.github.none')}</p>}
          <ul className="divide-y divide-border text-sm">
            {result.keys.map((k) => (
              <li
                key={`${k.kind}-${k.fingerprint}-${k.title}`}
                className="flex flex-wrap items-center gap-2 py-2"
              >
                <KeyRound aria-hidden className="size-4 text-fg-muted" />
                <span className="rounded bg-surface-muted px-1.5 text-xs">
                  {t(`connectedApps.github.kind.${k.kind}`)}
                </span>
                <span className="font-medium" dir="auto">
                  {k.title}
                </span>
                {k.fingerprint && (
                  <code dir="ltr" className="break-all text-xs text-fg-muted">
                    {k.fingerprint}
                  </code>
                )}
                <span className="text-xs text-fg-muted">
                  {k.createdAt && t('connectedApps.github.created', { date: fmt.date(k.createdAt) })}
                  {k.kind === 'ssh' &&
                    ` · ${k.lastUsedAt ? t('connectedApps.github.lastUsed', { date: fmt.date(k.lastUsedAt) }) : t('connectedApps.github.neverUsed')}`}
                </span>
              </li>
            ))}
          </ul>
          {result.notAllowed.length > 0 && (
            <p className="text-xs text-warn">
              {t('connectedApps.github.notAllowed', {
                lists: result.notAllowed.map((k) => t(`connectedApps.github.kind.${k}`)).join(', '),
              })}
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
