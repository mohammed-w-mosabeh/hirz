import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Check, Copy, FileText, Printer, Trash2, UserPlus } from 'lucide-react';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MSP_LOGO_MAX_BYTES,
  SEVERITY_BANDS,
  type MspSettings,
  type Workspace,
  type WorkspaceList,
  type WorkspaceReport,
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
import { ReauthPanel } from '../settings/ReauthPanel.tsx';
import { BrandHeader } from './BrandHeader.tsx';

type Run = (fn: () => Promise<unknown>) => Promise<void>;

/** Admin → Workspaces (ADR 0046): MSP mode, branding, client workspaces and their shared overviews. */
export function WorkspacesPage() {
  const { t } = useTranslation();
  const me = useMe();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<(() => Promise<unknown>) | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const settings = useQuery({ queryKey: keys.msp, queryFn: () => api.get<MspSettings>('/admin/msp') });
  const enabled = settings.data?.enabled ?? false;
  const list = useQuery({
    queryKey: keys.workspaces,
    queryFn: () => api.get<WorkspaceList>('/admin/workspaces'),
    enabled,
  });

  const run: Run = async (fn) => {
    setError(null);
    try {
      await fn();
      await Promise.all(
        [keys.msp, keys.workspaces, keys.branding].map((k) => qc.invalidateQueries({ queryKey: k })),
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reauth_required') setPending(() => fn);
      else setError(e);
    }
  };

  if (report && settings.data)
    return <ClientReport id={report} settings={settings.data} onClose={() => setReport(null)} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('msp.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('msp.intro')}</p>
      </div>
      <ErrorMessage error={error ?? settings.error ?? list.error} />
      {pending && me.data && (
        <ReauthPanel
          hasPasskey={me.data.security.passkeys.length > 0}
          hasPassword={me.data.security.totpEnabled}
          onDone={() => {
            const fn = pending;
            setPending(null);
            void run(fn);
          }}
        />
      )}
      {settings.data && <BrandingCard s={settings.data} run={run} />}
      {enabled && (
        <>
          <Alert tone="info">{t('msp.privacy')}</Alert>
          <CreateWorkspace run={run} />
          <Card className="space-y-3">
            <CardTitle>{t('msp.workspaces.title')}</CardTitle>
            {list.data?.workspaces.length === 0 && (
              <CardDescription>{t('msp.workspaces.none')}</CardDescription>
            )}
            <ul className="divide-y divide-border">
              {list.data?.workspaces.map((w) => (
                <WorkspaceRow key={w.id} w={w} run={run} onReport={() => setReport(w.id)} />
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}

function BrandingCard({ s, run }: { s: MspSettings; run: Run }) {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    name: s.branding.name,
    contact: s.branding.contact ?? '',
    accent: s.branding.accent ?? '#1f6f5c',
  });
  const [logoError, setLogoError] = useState(false);
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(() =>
      api.patch('/admin/msp', { name: form.name, contact: form.contact.trim() || null, accent: form.accent }),
    );
  };
  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setLogoError(false);
    if (!file) return;
    if (file.size > MSP_LOGO_MAX_BYTES || !['image/png', 'image/jpeg'].includes(file.type)) {
      setLogoError(true);
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    void run(() => api.put('/admin/msp/logo', { type: file.type, data: btoa(bin) }));
  };
  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 space-y-1">
          <CardTitle>{t('msp.mode.title')}</CardTitle>
          <CardDescription>{t('msp.mode.intro')}</CardDescription>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            role="switch"
            className="size-5 accent-brand-700"
            checked={s.enabled}
            disabled={!s.enabled && !form.name.trim()}
            onChange={(e) =>
              void run(() =>
                api.patch(
                  '/admin/msp',
                  e.target.checked ? { enabled: true, name: form.name } : { enabled: false },
                ),
              )
            }
          />
          {t('msp.mode.on')}
        </label>
      </div>
      <form onSubmit={save} className="grid gap-4 sm:grid-cols-3">
        <Field label={t('msp.brand.name')}>
          <Input
            value={form.name}
            maxLength={80}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <Field label={t('msp.brand.contact')}>
          <Input
            value={form.contact}
            maxLength={160}
            onChange={(e) => setForm({ ...form, contact: e.target.value })}
          />
        </Field>
        <Field label={t('msp.brand.accent')}>
          <Input
            type="color"
            value={form.accent}
            onChange={(e) => setForm({ ...form, accent: e.target.value })}
          />
        </Field>
        <div className="sm:col-span-3">
          <Button type="submit" variant="secondary" disabled={!form.name.trim()}>
            {t('common.save')}
          </Button>
        </div>
      </form>
      <div className="flex flex-wrap items-center gap-3">
        {s.branding.logo && <img src={s.branding.logo} alt="" className="h-10 max-w-40 object-contain" />}
        <label className="cursor-pointer text-sm font-medium underline">
          {t(s.branding.logo ? 'msp.brand.logoReplace' : 'msp.brand.logoAdd')}
          <input
            type="file"
            accept="image/png,image/jpeg"
            className="sr-only"
            onChange={(e) => void upload(e)}
          />
        </label>
        {s.branding.logo && (
          <Button size="sm" variant="ghost" onClick={() => void run(() => api.del('/admin/msp/logo'))}>
            {t('msp.brand.logoRemove')}
          </Button>
        )}
        <span className="text-xs text-fg-muted">{t('msp.brand.logoHelp')}</span>
      </div>
      {logoError && <Alert tone="warn">{t('msp.brand.logoBad')}</Alert>}
    </Card>
  );
}

function InviteLink({ url }: { url: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <Alert tone="ok">
      <span className="block">{t('msp.invite.shownOnce')}</span>
      <span className="mt-2 flex flex-wrap items-center gap-2">
        <code className="break-all rounded bg-surface-muted p-1 text-xs" dir="ltr">
          {url}
        </code>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}
        >
          {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
          {t(copied ? 'common.copied' : 'common.copy')}
        </Button>
      </span>
    </Alert>
  );
}

function CreateWorkspace({ run }: { run: Run }) {
  const { t } = useTranslation();
  const [form, setForm] = useState({ name: '', hint: '' });
  const [url, setUrl] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api.post<{ url: string }>('/admin/workspaces', {
        name: form.name,
        ...(form.hint.trim() ? { adminNameHint: form.hint.trim() } : {}),
      });
      setUrl(r.url);
      setForm({ name: '', hint: '' });
    });
  };
  return (
    <Card className="space-y-4">
      <CardTitle>{t('msp.create.title')}</CardTitle>
      <CardDescription>{t('msp.create.intro')}</CardDescription>
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-3">
        <Field label={t('msp.create.name')}>
          <Input
            value={form.name}
            maxLength={80}
            required
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <Field label={t('msp.create.hint')}>
          <Input
            value={form.hint}
            maxLength={80}
            onChange={(e) => setForm({ ...form, hint: e.target.value })}
          />
        </Field>
        <div className="flex items-end">
          <Button type="submit" disabled={!form.name.trim()}>
            <Building2 aria-hidden className="size-4" />
            {t('msp.create.submit')}
          </Button>
        </div>
      </form>
      {url && <InviteLink url={url} />}
    </Card>
  );
}

function WorkspaceRow({ w, run, onReport }: { w: Workspace; run: Run; onReport: () => void }) {
  const { t } = useTranslation();
  const f = useFormat();
  const [url, setUrl] = useState<string | null>(null);
  return (
    <li className="space-y-2 py-4 first:pt-0 last:pb-0" data-testid={`workspace-${w.id}`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{w.name}</p>
          <p className="text-sm text-fg-muted">
            {t('msp.workspaces.members', { count: w.members, active: w.activeMembers })}
            {' · '}
            {w.hasAdmin
              ? w.sharedAt
                ? t('msp.workspaces.shared', { date: f.date(w.sharedAt) })
                : t('msp.workspaces.notShared')
              : w.adminInvite
                ? t('msp.workspaces.invitePending', { date: f.date(w.adminInvite.expiresAt) })
                : t('msp.workspaces.noAdmin')}
          </p>
        </div>
        {w.sharedAt && (
          <Button size="sm" variant="secondary" onClick={onReport}>
            <FileText aria-hidden className="size-4" />
            {t('msp.workspaces.report')}
          </Button>
        )}
        {!w.hasAdmin && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void run(async () =>
                setUrl((await api.post<{ url: string }>(`/admin/workspaces/${w.id}/invite`, {})).url),
              )
            }
          >
            <UserPlus aria-hidden className="size-4" />
            {t('msp.workspaces.newInvite')}
          </Button>
        )}
        {w.members === 0 && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void run(() => api.del(`/admin/workspaces/${w.id}`))}
          >
            <Trash2 aria-hidden className="size-4" />
            {t('msp.workspaces.delete')}
          </Button>
        )}
      </div>
      {url && <InviteLink url={url} />}
    </li>
  );
}

/** Printable client report (ADR 0046): the shared overview only, under the provider's branding. */
function ClientReport({ id, settings, onClose }: { id: string; settings: MspSettings; onClose: () => void }) {
  const { t } = useTranslation();
  const f = useFormat();
  const q = useQuery({
    queryKey: [...keys.workspaces, id, 'report'],
    queryFn: () => api.get<WorkspaceReport>(`/admin/workspaces/${id}/report`),
  });
  const r = q.data;
  const trend = r?.overview.trend.filter((p) => p.total !== null) ?? [];
  const first = trend[0]?.total ?? null;
  const last = trend.at(-1)?.total ?? null;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2 print:hidden">
        <Button size="sm" variant="secondary" onClick={onClose}>
          {t('common.back')}
        </Button>
        <Button size="sm" variant="ghost" className="ms-auto" onClick={() => window.print()}>
          <Printer aria-hidden className="size-4" />
          {t('reports.print')}
        </Button>
      </div>
      <ErrorMessage error={q.error} />
      {r && (
        <article
          className="space-y-6 rounded-xl border border-border bg-surface p-6 print:border-0 print:p-0"
          data-sheet
        >
          <BrandHeader branding={settings.branding} />
          <header>
            <h2 className="text-xl font-semibold">{t('msp.report.title', { name: r.workspace.name })}</h2>
            <p className="text-sm text-fg-muted">{t('msp.report.date', { date: f.date(r.generatedAt) })}</p>
          </header>
          <section className="space-y-1 break-inside-avoid">
            <h3 className="font-semibold">{t('msp.report.score')}</h3>
            <p className="text-3xl font-semibold" data-testid="workspace-score">
              {r.overview.score.total === null ? '—' : f.number(Math.round(r.overview.score.total))}
            </p>
            <p className="text-sm text-fg-muted">
              {t('msp.report.coverage', {
                coverage: f.number(r.overview.score.coverage),
                members: r.workspace.members,
              })}
            </p>
            {first !== null && last !== null && trend.length > 1 && (
              <p className="text-sm">
                {t('msp.report.trend', { from: f.number(Math.round(first)), to: f.number(Math.round(last)) })}
              </p>
            )}
          </section>
          <section className="space-y-2 break-inside-avoid">
            <h3 className="font-semibold">{t('msp.report.open')}</h3>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {SEVERITY_BANDS.map((b) => (
                <div key={b} className="rounded-lg border border-border p-3">
                  <dt className="text-sm text-fg-muted">{t(`msp.band.${b}`)}</dt>
                  <dd className="text-2xl font-semibold">{f.number(r.overview.severity[b])}</dd>
                </div>
              ))}
            </dl>
          </section>
          {r.overview.topKinds.length > 0 && (
            <section className="space-y-2 break-inside-avoid">
              <h3 className="font-semibold">{t('msp.report.top')}</h3>
              <ul className="list-disc space-y-1 ps-5">
                {r.overview.topKinds.map((k) => (
                  <li key={k.kind}>
                    {t(`findings.kind.${k.kind}.short`, { count: k.count })} — {f.number(k.count)}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <p className="text-xs text-fg-muted">{t('msp.report.footer')}</p>
        </article>
      )}
    </div>
  );
}
