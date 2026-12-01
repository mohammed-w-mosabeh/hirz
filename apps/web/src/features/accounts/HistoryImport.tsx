import { History, ShieldCheck } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { historyCandidates, type HistoryCandidate } from '@hirz/analysis';
import { ImportError, parseHistory } from '@hirz/importers';
import { MAX_BULK_ACCOUNTS, type AccountBulkResult, type Identity } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Select } from '../../components/ui/select.tsx';

const MAX_SHOWN = 300;

/**
 * Add sites from a browser-history export (PLAN §2.3, ADR 0029). The file is parsed here, in the
 * browser; only the domains the user ticks are sent.
 */
export function HistoryImport({
  known,
  identities,
  onAdded,
}: {
  known: ReadonlySet<string>;
  identities: Identity[];
  onAdded: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<HistoryCandidate[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [onlyLikely, setOnlyLikely] = useState(true);
  const [identityId, setIdentityId] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<AccountBulkResult | null>(null);
  const emails = identities.filter((i) => i.type === 'email');

  const shown = useMemo(
    () => (candidates ?? []).filter((c) => !onlyLikely || c.likely).slice(0, MAX_SHOWN),
    [candidates, onlyLikely],
  );

  const pick = async (file: File | null) => {
    setCandidates(null);
    setParseError(null);
    setResult(null);
    if (!file) return;
    setBusy(true);
    try {
      const h = await parseHistory(new Uint8Array(await file.arrayBuffer()));
      const c = historyCandidates(h.hosts, known);
      setCandidates(c);
      setPicked(
        new Set(
          c
            .filter((x) => x.likely)
            .slice(0, MAX_BULK_ACCOUNTS)
            .map((x) => x.domain),
        ),
      );
    } catch (e) {
      setParseError(e instanceof ImportError ? e.code : 'failed');
    } finally {
      setBusy(false);
    }
  };

  const toggle = (d: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(d)) n.delete(d);
      else n.add(d);
      return n;
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const r = await api.post<AccountBulkResult>('/accounts/bulk', {
        domains: [...picked],
        ...(identityId ? { identityId } : {}),
      });
      setResult(r);
      setCandidates(null);
      setPicked(new Set());
      await onAdded();
    } catch (err) {
      setError(err);
    }
  };

  if (!open)
    return (
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)} data-testid="history-open">
        <History aria-hidden className="size-4" />
        {t('accounts.history.open')}
      </Button>
    );

  return (
    <div className="space-y-3 rounded-xl border border-border p-4" data-history-import>
      <div>
        <h3 className="font-medium">{t('accounts.history.title')}</h3>
        <p className="text-sm text-fg-muted">{t('accounts.history.intro')}</p>
      </div>
      <ul className="list-disc space-y-1 ps-5 text-sm text-fg-muted">
        <li>{t('accounts.history.howChrome')}</li>
        <li>{t('accounts.history.howSafari')}</li>
        <li>{t('accounts.history.howOther')}</li>
      </ul>
      <p className="flex gap-2 text-sm text-fg-muted">
        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
        {t('accounts.history.private')}
      </p>
      <Field label={t('accounts.history.file')}>
        <Input
          type="file"
          accept=".json,.zip,.csv,.txt,.html,application/json,application/zip,text/csv,text/plain,text/html"
          onChange={(e) => void pick(e.target.files?.[0] ?? null)}
          disabled={busy}
        />
      </Field>
      {busy && <p className="text-sm">{t('accounts.history.reading')}</p>}
      {parseError && (
        <Alert tone="danger">
          {t(`accounts.history.errors.${parseError}`, { defaultValue: t('accounts.history.errors.failed') })}
        </Alert>
      )}
      {result && (
        <Alert tone="ok">
          {t('accounts.history.added', { count: result.added, skipped: result.skipped })}
        </Alert>
      )}

      {candidates && candidates.length === 0 && <Alert tone="info">{t('accounts.history.none')}</Alert>}
      {candidates && candidates.length > 0 && (
        <form onSubmit={submit} className="space-y-3" data-testid="history-candidates">
          <p className="text-sm">
            {t('accounts.history.found', {
              count: candidates.length,
              likely: candidates.filter((c) => c.likely).length,
            })}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-brand-700"
              checked={onlyLikely}
              onChange={(e) => setOnlyLikely(e.target.checked)}
            />
            {t('accounts.history.onlyLikely')}
          </label>
          <ul className="max-h-80 divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {shown.map((c) => (
              <li key={c.domain}>
                <label className="flex items-center gap-2 px-3 py-1.5 text-sm" data-candidate={c.domain}>
                  <input
                    type="checkbox"
                    className="size-4 accent-brand-700"
                    checked={picked.has(c.domain)}
                    onChange={() => toggle(c.domain)}
                  />
                  <span className="min-w-0 flex-1 truncate" dir="ltr">
                    {c.domain}
                  </span>
                  <span className="shrink-0 text-xs text-fg-muted">
                    {t('accounts.history.visits', { count: c.visits })}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {emails.length > 0 && (
            <div className="max-w-sm">
              <Field label={t('accounts.history.identity')}>
                <Select value={identityId} onChange={(e) => setIdentityId(e.target.value)}>
                  <option value="">{t('accounts.history.noIdentity')}</option>
                  {emails.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.label ?? i.value}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
          {picked.size > MAX_BULK_ACCOUNTS && (
            <Alert tone="warn">{t('accounts.history.tooMany', { max: MAX_BULK_ACCOUNTS })}</Alert>
          )}
          <div className="flex gap-2">
            <Button type="submit" disabled={picked.size === 0 || picked.size > MAX_BULK_ACCOUNTS}>
              {t('accounts.history.add', { count: picked.size })}
            </Button>
            <Button variant="ghost" type="button" onClick={() => setCandidates(null)}>
              {t('common.cancel')}
            </Button>
          </div>
          <ErrorMessage error={error} />
        </form>
      )}
      {!candidates && (
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
          {t('accounts.history.close')}
        </Button>
      )}
    </div>
  );
}
