import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, KeyRound, Lock, ShieldCheck, Trash2, Unlock } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DIFF_FLAGS,
  IMPORT_SOURCES,
  type CsWrap,
  type ImportCreate,
  type ImportDiff,
  type ImportList,
  type ImportSummary,
  type VaultOverview,
} from '@hirz/shared';
import { api, ApiError } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys, providersQuery, useMe } from '../../lib/queries.ts';
import { passkeysAvailable } from '../../lib/webauthn.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Select } from '../../components/ui/select.tsx';
import { ReauthPanel } from '../settings/ReauthPanel.tsx';
import type { WorkerResult } from './protocol.ts';
import { evaluatePrf, VaultError, vaultWorker } from './vaultClient.ts';
import { syncHousehold, type SyncResult } from '../family/householdSync.ts';

type Analysed = Extract<WorkerResult, { payload: ImportCreate }>;
type Columns = Extract<WorkerResult, { columns: string[] }>;
/** Mirrors MAPPING_FIELDS in @hirz/importers (kept local so the importers stay out of the main bundle). */
const MAP_FIELDS = ['url', 'password', 'username', 'name', 'totp', 'modified'] as const;
const REQUIRED = new Set(['url', 'password']);

/** Passwords: zero-knowledge vault import (PLAN §5.1, ADR 0012). */
export function PasswordsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe();
  const [unlocked, setUnlocked] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [needReauth, setNeedReauth] = useState(false);
  const [household, setHousehold] = useState<SyncResult | null>(null);
  const wraps = useQuery({
    queryKey: keys.csWraps,
    queryFn: () => api.get<{ wraps: CsWrap[] }>('/me/client-secret'),
  });
  const overview = useQuery({
    queryKey: keys.vault,
    queryFn: () => api.get<VaultOverview>('/vault/overview'),
  });
  const imports = useQuery({ queryKey: keys.imports, queryFn: () => api.get<ImportList>('/imports') });
  const providers = useQuery(providersQuery);

  if (!me.data || !wraps.data) return <ErrorMessage error={me.error ?? wraps.error} />;
  const userId = me.data.user.id;
  const prfPasskeys = me.data.security.passkeys.filter((p) => p.prfSupported);
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: keys.csWraps }),
      qc.invalidateQueries({ queryKey: keys.vault }),
      qc.invalidateQueries({ queryKey: keys.imports }),
    ]);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reauth_required') setNeedReauth(true);
      else setError(e);
    }
  };
  const pwnedOn =
    !!providers.data?.egressEnabled &&
    !!providers.data.providers.find((p) => p.id === 'pwned_passwords')?.enabled;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('passwords.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('passwords.intro')}</p>
      </div>
      <Alert tone="info">
        <strong className="block">{t('passwords.zkTitle')}</strong>
        {t('passwords.zkBody')}
      </Alert>
      {needReauth && (
        <ReauthPanel
          hasPasskey={me.data.security.passkeys.length > 0}
          hasPassword={me.data.security.totpEnabled}
          onDone={async () => {
            setNeedReauth(false);
            await qc.invalidateQueries({ queryKey: keys.me });
          }}
        />
      )}
      <ErrorMessage error={error instanceof VaultError ? null : error} />
      {error instanceof VaultError && (
        <Alert tone="danger">
          {t(`passwords.errors.${error.code}`, { defaultValue: t('passwords.errors.failed') })}
        </Alert>
      )}

      {unlocked && household && !household.skipped && (
        <Alert tone={household.hasHrk ? 'ok' : 'info'} data-testid="household-key-status">
          {household.hasHrk ? t('family.keys.ready') : t('family.keys.waiting')}
          {household.shared > 0 && ` ${t('family.keys.shared', { count: household.shared })}`}
        </Alert>
      )}
      {!unlocked ? (
        <UnlockCard
          wraps={wraps.data.wraps}
          prfPasskeys={prfPasskeys}
          busyRun={run}
          onUnlocked={async () => {
            setUnlocked(true);
            await refresh();
            // Household key upkeep (ADR 0019); failures don't block importing.
            try {
              setHousehold(await syncHousehold());
              await qc.invalidateQueries({ queryKey: keys.household });
            } catch (e) {
              setError(e);
            }
          }}
          userId={userId}
        />
      ) : (
        <ImportCard
          pwnedOn={pwnedOn}
          busyRun={run}
          onLock={async () => {
            vaultWorker.terminate();
            setUnlocked(false);
          }}
          onImported={refresh}
        />
      )}

      {overview.data && overview.data.entries > 0 && <OverviewCard o={overview.data} />}

      {imports.data && imports.data.imports.length > 0 && (
        <Card className="space-y-3">
          <CardTitle>{t('passwords.history')}</CardTitle>
          <ImportHistory
            list={imports.data}
            onDelete={(id) => run(async () => (await api.del(`/imports/${id}`), await refresh()))}
          />
        </Card>
      )}

      {unlocked && (
        <UnlockMethods
          wraps={wraps.data.wraps}
          prfPasskeys={prfPasskeys}
          userId={userId}
          busyRun={run}
          onChanged={refresh}
        />
      )}
    </div>
  );
}

type Passkey = { id: string; credentialId: string; name: string };

function UnlockCard({
  wraps,
  prfPasskeys,
  userId,
  busyRun,
  onUnlocked,
}: {
  wraps: CsWrap[];
  prfPasskeys: Passkey[];
  userId: string;
  busyRun: (fn: () => Promise<unknown>) => Promise<void>;
  onUnlocked: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [busy, setBusy] = useState(false);
  const first = wraps.length === 0;
  const prfWraps = wraps.filter((w) => w.kind === 'prf');
  const passWrap = wraps.find((w) => w.kind === 'passphrase');
  const canPrf = passkeysAvailable() && (first ? prfPasskeys.length > 0 : prfWraps.length > 0);

  const go = (fn: () => Promise<void>) =>
    busyRun(async () => {
      setBusy(true);
      try {
        await fn();
        await onUnlocked();
      } finally {
        setBusy(false);
      }
    });

  const withPasskey = () =>
    go(async () => {
      const ids = first ? prfPasskeys.map((p) => p.credentialId) : prfWraps.map((w) => w.credentialId!);
      const { credentialId, output } = await evaluatePrf(ids);
      if (first) {
        const r = await vaultWorker.call<{ wrapped: string; salt: string | null }>({
          op: 'create',
          kind: 'prf',
          secret: output,
          userId,
        });
        await api.post('/me/client-secret/wraps', {
          kind: 'prf',
          credentialId,
          salt: null,
          wrapped: r.wrapped,
        });
      } else {
        const w = prfWraps.find((x) => x.credentialId === credentialId);
        if (!w) throw new VaultError('wrong_secret');
        await vaultWorker.call({
          op: 'unlock',
          kind: 'prf',
          secret: output,
          salt: null,
          wrapped: w.wrapped,
          userId,
        });
      }
    });

  const withPassphrase = (e: FormEvent) => {
    e.preventDefault();
    void go(async () => {
      if (first) {
        if (pass !== pass2) throw new VaultError('passphrase_mismatch');
        const r = await vaultWorker.call<{ wrapped: string; salt: string }>({
          op: 'create',
          kind: 'passphrase',
          secret: pass,
          userId,
        });
        await api.post('/me/client-secret/wraps', {
          kind: 'passphrase',
          credentialId: null,
          salt: r.salt,
          wrapped: r.wrapped,
        });
      } else {
        await vaultWorker.call({
          op: 'unlock',
          kind: 'passphrase',
          secret: pass,
          salt: passWrap!.salt,
          wrapped: passWrap!.wrapped,
          userId,
        });
      }
      setPass('');
      setPass2('');
    });
  };

  return (
    <Card className="space-y-4">
      <div className="flex items-center gap-2">
        <Lock aria-hidden className="size-5 text-brand-700 dark:text-brand-500" />
        <CardTitle>{t(first ? 'passwords.setupTitle' : 'passwords.unlockTitle')}</CardTitle>
      </div>
      <CardDescription>{t(first ? 'passwords.setupBody' : 'passwords.unlockBody')}</CardDescription>
      {canPrf && (
        <Button onClick={() => void withPasskey()} disabled={busy}>
          <KeyRound aria-hidden className="size-4" />
          {t(first ? 'passwords.usePasskey' : 'passwords.unlockPasskey')}
        </Button>
      )}
      {(first || passWrap) && (
        <form onSubmit={withPassphrase} className="space-y-3">
          {canPrf && <p className="text-sm text-fg-muted">{t('passwords.orPassphrase')}</p>}
          <Field label={t('passwords.passphrase')} help={first ? t('passwords.passphraseHelp') : undefined}>
            <Input
              type="password"
              autoComplete="off"
              minLength={first ? 12 : 1}
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              required
            />
          </Field>
          {first && (
            <Field label={t('passwords.passphraseRepeat')}>
              <Input
                type="password"
                autoComplete="off"
                value={pass2}
                onChange={(e) => setPass2(e.target.value)}
                required
              />
            </Field>
          )}
          <Button type="submit" variant={canPrf ? 'secondary' : 'primary'} disabled={busy}>
            <Unlock aria-hidden className="size-4" />
            {busy
              ? t('passwords.working')
              : t(first ? 'passwords.createPassphrase' : 'passwords.unlockPassphrase')}
          </Button>
        </form>
      )}
    </Card>
  );
}

function ImportCard({
  pwnedOn,
  busyRun,
  onLock,
  onImported,
}: {
  pwnedOn: boolean;
  busyRun: (fn: () => Promise<unknown>) => Promise<void>;
  onLock: () => Promise<void>;
  onImported: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [checkPwned, setCheckPwned] = useState(true);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<Analysed | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const [diff, setDiff] = useState<ImportDiff | null>(null);
  const [columns, setColumns] = useState<Columns | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [notDetected, setNotDetected] = useState(false);
  const generic = source === 'generic';

  /** Generic CSV (ADR 0021): the worker reads the header; the page sees column names only. */
  const loadColumns = (f: File) =>
    busyRun(async () => {
      setColumns(null);
      const c = await vaultWorker.call<Columns>({ op: 'csvColumns', file: await f.arrayBuffer() });
      setColumns(c);
      setMapping(c.guess);
    });
  const pickSource = (s: string) => {
    setSource(s);
    setNotDetected(false);
    if (s === 'generic' && file) void loadColumns(file);
    else setColumns(null);
  };
  const pickFile = (f: File | null) => {
    setFile(f);
    setColumns(null);
    setNotDetected(false);
    if (f && generic) void loadColumns(f);
  };
  const mappingReady = !generic || (!!columns && !!mapping.url && !!mapping.password);

  const analyse = (e: FormEvent) => {
    e.preventDefault();
    if (!file || !mappingReady) return;
    void busyRun(async () => {
      setResult(null);
      setDone(null);
      setDiff(null);
      setProgress({ done: 0, total: 0 });
      try {
        const buf = await file.arrayBuffer();
        const r = await vaultWorker.call<Analysed>(
          {
            op: 'import',
            file: buf,
            source: source || null,
            checkPwned: pwnedOn && checkPwned,
            ...(generic ? { mapping } : {}),
          },
          (d, tot) => setProgress({ done: d, total: tot }),
        );
        setResult(r);
      } catch (err) {
        // An unrecognised CSV: offer the column mapper instead of a dead end.
        if (
          err instanceof VaultError &&
          err.code === 'unknown_format' &&
          !source &&
          /\.csv$/i.test(file.name)
        ) {
          setSource('generic');
          setNotDetected(true);
          setProgress(null);
          const c = await vaultWorker.call<Columns>({ op: 'csvColumns', file: await file.arrayBuffer() });
          setColumns(c);
          setMapping(c.guess);
          return;
        }
        throw err;
      } finally {
        setProgress(null);
      }
    });
  };

  const upload = () =>
    busyRun(async () => {
      if (!result) return;
      const saved = await api.post<ImportSummary>('/imports', result.payload);
      setDone(result.payload.entries.length);
      setDiff(saved.summary.diff?.previous ? saved.summary.diff : null);
      setResult(null);
      setFile(null);
      setColumns(null);
      await onImported();
    });

  const p = result?.payload;
  const weak = p?.entries.filter((e) => e.strength !== null && e.strength <= 2).length ?? 0;
  const pwned = p?.entries.filter((e) => (e.pwnedCount ?? 0) > 0).length ?? 0;
  const counts = new Map<string, number>();
  for (const e of p?.entries ?? [])
    if (e.reuseGroup) counts.set(e.reuseGroup, (counts.get(e.reuseGroup) ?? 0) + 1);
  const reused = [...counts.values()].filter((n) => n > 1).reduce((a, b) => a + b, 0);

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <FileUp aria-hidden className="size-5 text-brand-700 dark:text-brand-500" />
        <CardTitle className="flex-1">{t('passwords.importTitle')}</CardTitle>
        <Button variant="ghost" size="sm" onClick={() => void onLock()}>
          <Lock aria-hidden className="size-4" />
          {t('passwords.lock')}
        </Button>
      </div>
      {done !== null && <Alert tone="ok">{t('passwords.uploaded', { count: done })}</Alert>}
      {diff && <DiffView diff={diff} />}
      <form onSubmit={analyse} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('passwords.source')}>
            <Select value={source} onChange={(e) => pickSource(e.target.value)}>
              <option value="">{t('passwords.sourceAuto')}</option>
              {IMPORT_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {t(`passwords.sources.${s}`)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('passwords.file')} help={t('passwords.fileHelp')}>
            <Input
              type="file"
              accept=".csv,.json,.1pux,.xml,text/csv,application/json,text/xml,application/xml"
              onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
              required
            />
          </Field>
        </div>
        {generic && columns && (
          <ColumnMapper columns={columns} mapping={mapping} notDetected={notDetected} onChange={setMapping} />
        )}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-brand-700"
            checked={pwnedOn && checkPwned}
            disabled={!pwnedOn}
            onChange={(e) => setCheckPwned(e.target.checked)}
          />
          {t(pwnedOn ? 'passwords.checkPwned' : 'passwords.pwnedOff')}
        </label>
        <Button type="submit" disabled={!file || !mappingReady || progress !== null}>
          {progress
            ? t('passwords.analysing', { done: progress.done, total: progress.total })
            : t('passwords.analyse')}
        </Button>
      </form>

      {p && result && (
        <div className="space-y-3 rounded-xl border border-border p-4" data-testid="import-preview">
          <h3 className="font-medium">
            {t('passwords.previewTitle', { source: t(`passwords.sources.${p.sourceType}`) })}
          </h3>
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            <li>{t('passwords.stat.entries', { count: p.entries.length })}</li>
            <li>{t('passwords.stat.weak', { count: weak })}</li>
            <li>
              {result.pwnedChecked
                ? t('passwords.stat.pwned', { count: pwned })
                : t('passwords.stat.pwnedSkipped')}
            </li>
            <li>{t('passwords.stat.reused', { count: reused })}</li>
          </ul>
          <p className="flex gap-2 text-sm text-fg-muted">
            <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
            {t('passwords.whatLeaves', { prefixes: result.prefixesSent })}
          </p>
          <div className="flex gap-2">
            <Button onClick={() => void upload()}>{t('passwords.upload')}</Button>
            <Button variant="ghost" onClick={() => setResult(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function ColumnMapper({
  columns,
  mapping,
  notDetected,
  onChange,
}: {
  columns: Columns;
  mapping: Record<string, string>;
  notDetected: boolean;
  onChange: (m: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="space-y-3 rounded-xl border border-border p-4" data-testid="column-mapper">
      <legend className="px-1 font-medium">{t('passwords.mapping.title')}</legend>
      {notDetected && <Alert tone="info">{t('passwords.mapping.notDetected')}</Alert>}
      <p className="text-sm text-fg-muted">{t('passwords.mapping.body', { count: columns.rows })}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {MAP_FIELDS.map((f) => (
          <Field key={f} label={`${t(`passwords.mapping.fields.${f}`)}${REQUIRED.has(f) ? ' *' : ''}`}>
            <Select
              value={mapping[f] ?? ''}
              required={REQUIRED.has(f)}
              onChange={(e) => {
                const next = { ...mapping };
                if (e.target.value) next[f] = e.target.value;
                else delete next[f];
                onChange(next);
              }}
            >
              <option value="">{t('passwords.mapping.none')}</option>
              {columns.columns.map((c) => (
                <option
                  key={c}
                  value={c}
                  disabled={Object.entries(mapping).some(([k, v]) => v === c && k !== f)}
                >
                  {c}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      </div>
    </fieldset>
  );
}

const total = (f: ImportDiff['fixed']) => DIFF_FLAGS.reduce((a, k) => a + f[k], 0);

/** Re-import diff (ADR 0021): counts only, from derived facts. */
function DiffView({ diff }: { diff: ImportDiff }) {
  const { t } = useTranslation();
  const flags = (f: ImportDiff['fixed']) =>
    DIFF_FLAGS.filter((k) => f[k] > 0)
      .map((k) => t(`passwords.diff.flag.${k}`, { count: f[k] }))
      .join(' · ');
  const fixed = total(diff.fixed);
  const regressed = total(diff.regressed);
  const moves = (['added', 'removed', 'changed'] as const).filter((k) => diff[k] > 0);
  return (
    <div className="space-y-2 rounded-xl border border-border p-4 text-sm" data-testid="import-diff">
      <h3 className="font-medium">{t('passwords.diff.title')}</h3>
      {fixed > 0 && (
        <p className="text-ok">
          <strong>{t('passwords.diff.fixed')}:</strong> {flags(diff.fixed)}
        </p>
      )}
      {regressed > 0 && (
        <p className="text-warn">
          <strong>{t('passwords.diff.regressed')}:</strong> {flags(diff.regressed)}
        </p>
      )}
      {fixed === 0 && regressed === 0 && <p>{t('passwords.diff.nothing')}</p>}
      {moves.length > 0 && (
        <p className="text-fg-muted">
          {moves.map((k) => t(`passwords.diff.${k}`, { count: diff[k] })).join(' · ')}
        </p>
      )}
      <p className="text-xs text-fg-muted">{t('passwords.diff.basis')}</p>
    </div>
  );
}

function OverviewCard({ o }: { o: VaultOverview }) {
  const { t } = useTranslation();
  const reusedEntries = o.reusedGroups.reduce((a, g) => a + g.domains.length, 0);
  return (
    <Card className="space-y-4" data-testid="vault-overview">
      <CardTitle>{t('passwords.overviewTitle')}</CardTitle>
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label={t('passwords.overview.entries')} value={o.entries} />
        <Stat label={t('passwords.overview.weak')} value={o.weak} warn />
        <Stat label={t('passwords.overview.pwned')} value={o.pwnedChecked ? o.pwned : null} warn />
        <Stat label={t('passwords.overview.reused')} value={reusedEntries} warn />
      </div>
      {o.duplicatesMerged > 0 && (
        <p className="text-sm text-fg-muted">{t('passwords.merged', { count: o.duplicatesMerged })}</p>
      )}
      {o.reusedGroups.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">{t('passwords.reusedTitle')}</h3>
          <ul className="space-y-1 text-sm">
            {o.reusedGroups.map((g, i) => (
              <li key={g.reuseGroup} className="rounded-lg bg-surface-muted px-3 py-2">
                {t('passwords.reusedGroup', { n: i + 1 })}{' '}
                <span dir="ltr">{g.domains.map((d) => d ?? t('passwords.noDomain')).join(', ')}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-fg-muted">{t('passwords.findingsHint')}</p>
    </Card>
  );
}

function Stat({ label, value, warn }: { label: string; value: number | null; warn?: boolean }) {
  const fmt = useFormat();
  return (
    <div className="rounded-xl border border-border p-3">
      <p className="text-xs text-fg-muted">{label}</p>
      <p className={`text-2xl font-semibold ${warn && value ? 'text-warn' : ''}`}>
        {value === null ? '—' : fmt.number(value)}
      </p>
    </div>
  );
}

function ImportHistory({ list, onDelete }: { list: ImportList; onDelete: (id: string) => void }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  return (
    <ul className="divide-y divide-border text-sm">
      {list.imports.map((i) => (
        <li key={i.id} className="flex flex-wrap items-center gap-3 py-2">
          <span className="font-medium">{t(`passwords.sources.${i.sourceType}`)}</span>
          <span className="text-fg-muted">{fmt.dateTime(i.importedAt)}</span>
          <span className="text-fg-muted">{t('passwords.stat.entries', { count: i.entryCount })}</span>
          {i.summary.diff?.previous && (
            <span className="text-fg-muted" title={t('passwords.diff.basis')}>
              {t('passwords.diff.short', {
                fixed: total(i.summary.diff.fixed),
                regressed: total(i.summary.diff.regressed),
              })}
            </span>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="ms-auto"
            onClick={() => onDelete(i.id)}
            aria-label={t('passwords.deleteImport')}
          >
            <Trash2 aria-hidden className="size-4" />
          </Button>
        </li>
      ))}
    </ul>
  );
}

function UnlockMethods({
  wraps,
  prfPasskeys,
  userId,
  busyRun,
  onChanged,
}: {
  wraps: CsWrap[];
  prfPasskeys: Passkey[];
  userId: string;
  busyRun: (fn: () => Promise<unknown>) => Promise<void>;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [pass, setPass] = useState('');
  const missing = prfPasskeys.filter((p) => !wraps.some((w) => w.credentialId === p.credentialId));
  const hasPass = wraps.some((w) => w.kind === 'passphrase');
  const addPasskey = (p: Passkey) =>
    busyRun(async () => {
      const { credentialId, output } = await evaluatePrf([p.credentialId]);
      const r = await vaultWorker.call<{ wrapped: string; salt: string | null }>({
        op: 'wrap',
        kind: 'prf',
        secret: output,
        userId,
      });
      await api.post('/me/client-secret/wraps', {
        kind: 'prf',
        credentialId,
        salt: null,
        wrapped: r.wrapped,
      });
      await onChanged();
    });
  const addPass = (e: FormEvent) => {
    e.preventDefault();
    void busyRun(async () => {
      const r = await vaultWorker.call<{ wrapped: string; salt: string }>({
        op: 'wrap',
        kind: 'passphrase',
        secret: pass,
        userId,
      });
      await api.post('/me/client-secret/wraps', {
        kind: 'passphrase',
        credentialId: null,
        salt: r.salt,
        wrapped: r.wrapped,
      });
      setPass('');
      await onChanged();
    });
  };
  return (
    <Card className="space-y-3">
      <CardTitle>{t('passwords.methodsTitle')}</CardTitle>
      <CardDescription>{t('passwords.methodsBody')}</CardDescription>
      <ul className="text-sm">
        {wraps
          .filter((w) => w.kind !== 'device')
          .map((w) => (
            <li key={w.id}>
              {w.kind === 'passphrase'
                ? t('passwords.methodPassphrase')
                : t('passwords.methodPasskey', {
                    name: prfPasskeys.find((p) => p.credentialId === w.credentialId)?.name ?? '—',
                  })}
            </li>
          ))}
      </ul>
      {missing.map((p) => (
        <Button key={p.id} variant="secondary" size="sm" onClick={() => void addPasskey(p)}>
          {t('passwords.addPasskey', { name: p.name })}
        </Button>
      ))}
      {!hasPass && (
        <form onSubmit={addPass} className="flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1">
            <Field label={t('passwords.addPassphrase')} help={t('passwords.passphraseHelp')}>
              <Input
                type="password"
                autoComplete="off"
                minLength={12}
                value={pass}
                onChange={(e) => setPass(e.target.value)}
                required
              />
            </Field>
          </div>
          <Button type="submit" variant="secondary" size="sm">
            {t('common.save')}
          </Button>
        </form>
      )}
    </Card>
  );
}
