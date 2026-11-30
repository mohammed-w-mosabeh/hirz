import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Check, Copy, UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  HOUSEHOLD_ROLES,
  type Household,
  type HouseholdRole,
  type HouseholdState,
  type InviteCreated,
  type Member,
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
import { MemberSummaryPanel } from './MemberSummary.tsx';

export const householdQuery = {
  queryKey: keys.household,
  queryFn: () => api.get<HouseholdState>('/household'),
};

/** Run an action; on `reauth_required` show the re-auth panel and retry once confirmed. */
function useGuarded() {
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<(() => Promise<unknown>) | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: keys.household });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reauth_required') setPending(() => fn);
      else setError(e);
    }
  };
  return { error, pending, run, clear: () => setPending(null) };
}

export function FamilyPage() {
  const { t } = useTranslation();
  const me = useMe();
  const q = useQuery(householdQuery);
  const g = useGuarded();
  if (!me.data || !q.data) return null;
  const { household, canCreate } = q.data;
  const { security } = me.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('family.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('family.intro')}</p>
      </div>
      <ErrorMessage error={g.error} />
      {g.pending && (
        <ReauthPanel
          hasPasskey={security.passkeys.length > 0}
          hasPassword={security.totpEnabled}
          onDone={() => {
            const fn = g.pending!;
            g.clear();
            void g.run(fn);
          }}
        />
      )}
      {!household ? (
        canCreate ? (
          <CreateHousehold run={g.run} />
        ) : (
          <Alert tone="info">{t('family.notInHousehold')}</Alert>
        )
      ) : (
        <HouseholdView h={household} myId={me.data.user.id} run={g.run} />
      )}
    </div>
  );
}

type Run = (fn: () => Promise<unknown>) => Promise<void>;

function CreateHousehold({ run }: { run: Run }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post('/household', { name }));
  };
  return (
    <Card>
      <form onSubmit={submit} className="space-y-4">
        <CardTitle>{t('family.create.title')}</CardTitle>
        <CardDescription>{t('family.create.intro')}</CardDescription>
        <Field label={t('family.create.name')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
        </Field>
        <Button type="submit" disabled={!name.trim()}>
          {t('family.create.submit')}
        </Button>
      </form>
    </Card>
  );
}

function HouseholdView({ h, myId, run }: { h: Household; myId: string; run: Run }) {
  const { t } = useTranslation();
  const f = useFormat();
  const navigate = useNavigate();
  const admin = h.myRole === 'admin';
  const [open, setOpen] = useState<string | null>(null);

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <CardTitle>{h.name}</CardTitle>
          <span className="text-sm text-fg-muted">{t(`family.role.${h.myRole}`)}</span>
        </div>
        {admin && (
          <p className="mt-2" data-testid="household-score">
            {h.score.total === null
              ? t('family.score.none')
              : t('family.score.total', {
                  score: f.number(Math.round(h.score.total)),
                  coverage: f.number(h.score.coverage),
                })}
          </p>
        )}
      </Card>

      <Card>
        <CardTitle>{t('family.members.title')}</CardTitle>
        <ul className="mt-3 divide-y divide-border">
          {h.members.map((m) => (
            <li key={m.userId} className="py-3" data-testid={`member-${m.userId}`}>
              <MemberRow
                m={m}
                me={m.userId === myId}
                admin={admin}
                run={run}
                onSummary={() => setOpen(open === m.userId ? null : m.userId)}
              />
              {admin && open === m.userId && <MemberSummaryPanel userId={m.userId} />}
            </li>
          ))}
        </ul>
      </Card>

      {admin && <Invites h={h} run={run} />}

      <Card>
        <CardTitle>{t('family.privacy.title')}</CardTitle>
        <CardDescription>
          {t(h.myRole === 'dependent' ? 'family.privacy.dependent' : 'family.privacy.member')}
        </CardDescription>
        {h.myRole !== 'dependent' && (
          <label className="mt-3 flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-brand-700"
              checked={h.myShareDetails}
              onChange={(e) =>
                void run(() => api.put('/household/me/share', { shareDetails: e.target.checked }))
              }
            />
            <span>{t('family.privacy.share')}</span>
          </label>
        )}
        <div className="mt-4">
          <Button
            variant="secondary"
            onClick={() =>
              void run(async () => {
                await api.del(`/household/members/${myId}`);
                await navigate({ to: '/family' });
              })
            }
          >
            {t('family.leave')}
          </Button>
        </div>
      </Card>
    </>
  );
}

function MemberRow({
  m,
  me,
  admin,
  run,
  onSummary,
}: {
  m: Member;
  me: boolean;
  admin: boolean;
  run: Run;
  onSummary: () => void;
}) {
  const { t } = useTranslation();
  const f = useFormat();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="min-w-40 flex-1">
        <span className="font-medium">{m.displayName}</span>
        {me && <span className="ms-2 text-sm text-fg-muted">{t('family.members.you')}</span>}
        <span className="block text-sm text-fg-muted">
          {t(`family.role.${m.role}`)}
          {!m.active && ` · ${t('family.members.onboarding')}`}
        </span>
      </div>
      {admin && (
        <span className="text-sm" data-testid="member-score">
          {m.score === null
            ? t('family.score.memberNone')
            : t('score.outOf', { score: f.number(Math.round(m.score)) })}
        </span>
      )}
      {admin && !me && (
        <>
          <Select
            className="w-auto"
            aria-label={t('family.members.role', { name: m.displayName })}
            value={m.role}
            onChange={(e) =>
              void run(() =>
                api.patch(`/household/members/${m.userId}`, { role: e.target.value as HouseholdRole }),
              )
            }
          >
            {HOUSEHOLD_ROLES.map((r) => (
              <option key={r} value={r}>
                {t(`family.role.${r}`)}
              </option>
            ))}
          </Select>
          <Button size="sm" variant="secondary" onClick={onSummary}>
            {t('family.members.view')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void run(() => api.del(`/household/members/${m.userId}`))}
          >
            {t('family.members.remove')}
          </Button>
        </>
      )}
    </div>
  );
}

function Invites({ h, run }: { h: Household; run: Run }) {
  const { t } = useTranslation();
  const f = useFormat();
  const [form, setForm] = useState<{ role: HouseholdRole; nameHint: string; email: string }>({
    role: 'member',
    nameHint: '',
    email: '',
  });
  const [created, setCreated] = useState<(InviteCreated & { emailRequested: boolean }) | null>(null);
  const [copied, setCopied] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api.post<InviteCreated>('/household/invites', {
        role: form.role,
        ...(form.nameHint.trim() ? { nameHint: form.nameHint.trim() } : {}),
        ...(form.email.trim() ? { email: form.email.trim() } : {}),
      });
      setCreated({ ...r, emailRequested: !!form.email.trim() });
      setCopied(false);
      setForm({ role: 'member', nameHint: '', email: '' });
    });
  };
  return (
    <Card>
      <CardTitle>{t('family.invite.title')}</CardTitle>
      <CardDescription>{t('family.invite.intro')}</CardDescription>
      {created && (
        <div className="mt-3 space-y-2">
          <Alert tone={created.emailRequested && !created.invite.emailed ? 'warn' : 'ok'}>
            {t(
              created.invite.emailed
                ? 'family.invite.createdEmailed'
                : created.emailRequested
                  ? 'family.invite.emailFailed'
                  : 'family.invite.created',
            )}
          </Alert>
          <code
            dir="ltr"
            data-testid="invite-link"
            className="block break-all rounded-lg bg-surface-muted p-3 font-mono text-sm"
          >
            {created.url}
          </code>
          <Button
            variant="secondary"
            size="sm"
            onClick={async () => {
              await navigator.clipboard.writeText(created.url);
              setCopied(true);
            }}
          >
            {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
            {t(copied ? 'common.copied' : 'common.copy')}
          </Button>
        </div>
      )}
      <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-3">
        <Field label={t('family.invite.role')}>
          <Select
            value={form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value as HouseholdRole })}
          >
            {HOUSEHOLD_ROLES.map((r) => (
              <option key={r} value={r}>
                {t(`family.role.${r}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('family.invite.nameHint')}>
          <Input
            value={form.nameHint}
            maxLength={80}
            onChange={(e) => setForm({ ...form, nameHint: e.target.value })}
          />
        </Field>
        <Field label={t('family.invite.email')} help={t('family.invite.emailHelp')}>
          <Input
            type="email"
            dir="ltr"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </Field>
        <div className="sm:col-span-3">
          <Button type="submit">
            <UserPlus aria-hidden className="size-4" />
            {t('family.invite.submit')}
          </Button>
        </div>
      </form>
      {h.invites.length > 0 && (
        <ul className="mt-4 divide-y divide-border text-sm">
          {h.invites.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="flex-1">
                {i.nameHint ?? t('family.invite.unnamed')} · {t(`family.role.${i.role}`)} ·{' '}
                {t('family.invite.expires', { date: f.date(i.expiresAt) })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void run(() => api.del(`/household/invites/${i.id}`))}
              >
                {t('family.invite.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
