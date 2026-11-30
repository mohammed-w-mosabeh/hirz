import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, LifeBuoy, XCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DRILL_ANSWERS,
  type Account,
  type Drill,
  type DrillAnswer,
  type DrillAnswers,
  type DrillItem,
  type DrillList,
  type Identity,
  type SecurityKeyList,
} from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { keys as qk } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Select } from '../../components/ui/select.tsx';

const INTERVALS = [3, 4, 6, 9, 12] as const;
const GRACE_MS = 14 * 86_400_000;

/** Recovery fire drills for critical accounts (PLAN §2.3, ADR 0022). */
export function DrillsSection({
  accounts,
  identities,
  onChanged,
}: {
  accounts: Account[];
  identities: Identity[];
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: [...qk.drills, accounts.map((a) => a.updatedAt).join()],
    queryFn: () => api.get<DrillList>('/drills'),
  });
  const keyList = useQuery({
    queryKey: qk.securityKeys,
    queryFn: () => api.get<SecurityKeyList>('/security-keys'),
  });
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await Promise.all([qc.invalidateQueries({ queryKey: qk.drills }), onChanged()]);
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  const byId = new Map(accounts.map((a) => [a.id, a]));
  if (!q.data) return <ErrorMessage error={q.error} />;
  const now = Date.now();
  const due = q.data.pending.filter((d) => d.dueAt <= now);
  const later = q.data.pending.filter((d) => d.dueAt > now);
  if (q.data.pending.length === 0 && q.data.history.length === 0) return null;

  return (
    <Card className="space-y-4" aria-labelledby="drills-heading">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1">
          <CardTitle id="drills-heading">{t('accounts.drills.title')}</CardTitle>
          <CardDescription>{t('accounts.drills.intro')}</CardDescription>
        </div>
        <div className="w-44">
          <Field label={t('accounts.drills.every')}>
            <Select
              value={q.data.months}
              onChange={(e) =>
                void run(() => api.put('/drills/settings', { months: Number(e.target.value) }))
              }
            >
              {INTERVALS.map((m) => (
                <option key={m} value={m}>
                  {t('accounts.drills.months', { count: m })}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </div>
      <ErrorMessage error={error} />
      {due.length === 0 && <Alert tone="ok">{t('accounts.drills.noneDue')}</Alert>}
      <ul className="space-y-3">
        {due.map((d) => {
          const a = byId.get(d.accountId);
          if (!a) return null;
          const overdue = now - d.dueAt > GRACE_MS;
          return (
            <li key={d.id} className="space-y-3 rounded-xl border border-border p-3" data-drill={a.domain}>
              <div className="flex flex-wrap items-center gap-2">
                <LifeBuoy aria-hidden className="size-4 text-brand-700 dark:text-brand-500" />
                <span className="font-medium" dir="ltr">
                  {a.label}
                </span>
                <span className={`text-sm ${overdue ? 'text-warn' : 'text-fg-muted'}`}>
                  {t(overdue ? 'accounts.drills.overdue' : 'accounts.drills.dueSince', {
                    date: fmt.date(d.dueAt),
                  })}
                </span>
                {open !== d.id && (
                  <Button size="sm" variant="secondary" className="ms-auto" onClick={() => setOpen(d.id)}>
                    {t('accounts.drills.start')}
                  </Button>
                )}
              </div>
              {open === d.id && (
                <DrillForm
                  drill={d}
                  account={a}
                  identities={identities}
                  keyLabels={(keyList.data?.keys ?? [])
                    .filter((k) => a.keyIds.includes(k.id))
                    .map((k) => k.label)}
                  onCancel={() => setOpen(null)}
                  onSubmit={async (items) => {
                    if (await run(() => api.post(`/drills/${d.id}/complete`, { items }))) setOpen(null);
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      {later.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">
            {t('accounts.drills.upcoming', { count: later.length })}
          </summary>
          <ul className="mt-2 space-y-1">
            {later.map((d) => (
              <li key={d.id}>
                <span dir="ltr">{byId.get(d.accountId)?.label ?? '—'}</span>
                {' · '}
                {t('accounts.drills.dueOn', { date: fmt.date(d.dueAt) })}
              </li>
            ))}
          </ul>
        </details>
      )}
      {q.data.history.length > 0 && (
        <div className="space-y-1 text-sm">
          <h3 className="font-medium">{t('accounts.drills.history')}</h3>
          <ul className="space-y-1">
            {q.data.history.slice(0, 5).map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2">
                {d.status === 'passed' ? (
                  <CheckCircle2 aria-hidden className="size-4 text-ok" />
                ) : (
                  <XCircle aria-hidden className="size-4 text-danger" />
                )}
                <span dir="ltr">{byId.get(d.accountId)?.label ?? '—'}</span>
                <span className="text-fg-muted">
                  {t(`accounts.drills.status.${d.status}`)} · {fmt.date(d.completedAt!)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function DrillForm({
  drill,
  account,
  identities,
  keyLabels,
  onCancel,
  onSubmit,
}: {
  drill: Drill;
  account: Account;
  identities: Identity[];
  keyLabels: string[];
  onCancel: () => void;
  onSubmit: (items: DrillAnswers) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [answers, setAnswers] = useState<Partial<Record<DrillItem, DrillAnswer>>>({});
  const contact = [account.recovery.emailIdentityId, account.recovery.phoneIdentityId]
    .map((id) => identities.find((i) => i.id === id)?.value)
    .filter((v): v is string => !!v);
  const context: Record<DrillItem, string | null> = {
    codes: account.codesLocation
      ? t('accounts.drills.context.codes', { location: account.codesLocation })
      : null,
    contact: contact.length ? t('accounts.drills.context.contact', { contact: contact.join(', ') }) : null,
    backup_key: keyLabels.length
      ? t('accounts.drills.context.backup_key', { keys: keyLabels.join(', ') })
      : null,
  };
  const complete = drill.items.every((i) => answers[i]);
  const allSkipped = drill.items.every((i) => answers[i] === 'skipped');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (complete && !allSkipped) void onSubmit(answers);
  };
  return (
    <form
      onSubmit={submit}
      className="space-y-3"
      aria-label={t('accounts.drills.formLabel', { name: account.label })}
    >
      {drill.items.map((item) => (
        <fieldset key={item} className="space-y-1">
          <legend className="text-sm font-medium">{t(`accounts.drills.item.${item}`)}</legend>
          {context[item] && <p className="text-xs text-fg-muted">{context[item]}</p>}
          <div className="flex flex-wrap gap-4">
            {DRILL_ANSWERS.map((ans) => (
              <label key={ans} className="flex items-center gap-1.5 text-sm">
                <input
                  type="radio"
                  className="size-4 accent-brand-700"
                  name={`${drill.id}-${item}`}
                  checked={answers[item] === ans}
                  onChange={() => setAnswers({ ...answers, [item]: ans })}
                  required
                />
                {t(`accounts.drills.answer.${ans}`)}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      {complete && allSkipped && <p className="text-sm text-warn">{t('accounts.drills.allSkipped')}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!complete || allSkipped}>
          {t('accounts.drills.finish')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}
