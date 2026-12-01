import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleHelp, Laptop, Monitor, Smartphone, Tablet, Trash2, XCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DEVICE_ANSWERS,
  DEVICE_KINDS,
  DEVICE_OSES,
  type Device,
  type DeviceAnswer,
  type DeviceCheck,
  type DeviceKind,
  type DeviceList,
  type DeviceOs,
  type DevicePosture,
} from '@hirz/shared';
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

const ICON = { phone: Smartphone, tablet: Tablet, laptop: Laptop, desktop: Monitor } as const;
const ANSWER_ICON = { yes: CheckCircle2, no: XCircle, unknown: CircleHelp } as const;
const ANSWER_TONE = { yes: 'text-ok', no: 'text-danger', unknown: 'text-fg-muted' } as const;
/** Sensible default system per kind for the add form. */
const DEFAULT_OS: Record<DeviceKind, DeviceOs> = {
  phone: 'android',
  tablet: 'ios',
  laptop: 'windows',
  desktop: 'windows',
};

type Guard = (fn: () => Promise<unknown>) => Promise<boolean>;

/** The user's devices and guided checks (PLAN §2.8, ADR 0030). */
export function DevicesPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({ queryKey: keys.devices, queryFn: () => api.get<DeviceList>('/devices') });
  const guarded: Guard = async (fn) => {
    setError(null);
    try {
      await fn();
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.devices }),
        qc.invalidateQueries({ queryKey: keys.findings }),
      ]);
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  const list = q.data?.devices;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('devices.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('devices.intro')}</p>
      </div>
      <ErrorMessage error={error ?? q.error} />
      {list && list.length === 0 && <Alert tone="info">{t('devices.empty')}</Alert>}
      {list?.map((d) => (
        <DeviceCard key={d.id} d={d} guarded={guarded} />
      ))}
      {list && <AddDevice guarded={guarded} />}
    </div>
  );
}

function AddDevice({ guarded }: { guarded: Guard }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<DeviceKind>('phone');
  const [os, setOs] = useState<DeviceOs>(DEFAULT_OS.phone);
  const [osVersion, setOsVersion] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void guarded(async () => {
      await api.post('/devices', { name: name.trim(), kind, os, osVersion: osVersion.trim() || null });
      setName('');
      setOsVersion('');
    });
  };
  return (
    <Card className="space-y-3">
      <CardTitle>{t('devices.add.title')}</CardTitle>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={t('devices.add.name')}>
          <Input
            value={name}
            placeholder={t('devices.add.namePlaceholder')}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </Field>
        <Field label={t('devices.add.kind')}>
          <Select
            value={kind}
            onChange={(e) => {
              const k = e.target.value as DeviceKind;
              setKind(k);
              setOs(DEFAULT_OS[k]);
            }}
          >
            {DEVICE_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`devices.kind.${k}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('devices.add.os')}>
          <Select value={os} onChange={(e) => setOs(e.target.value as DeviceOs)}>
            {DEVICE_OSES.map((o) => (
              <option key={o} value={o}>
                {t(`devices.os.${o}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('devices.add.osVersion')}>
          <Input value={osVersion} maxLength={40} dir="ltr" onChange={(e) => setOsVersion(e.target.value)} />
        </Field>
        <div>
          <Button type="submit">{t('devices.add.submit')}</Button>
        </div>
      </form>
    </Card>
  );
}

function DeviceCard({ d, guarded }: { d: Device; guarded: Guard }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [editing, setEditing] = useState(d.reviewedAt === null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [saved, setSaved] = useState(false);
  const Icon = ICON[d.kind];
  const done = d.checks.filter((c) => c.answer !== 'unknown').length;
  const failed = d.checks.filter((c) => c.answer === 'no').length;
  return (
    <Card className="space-y-4" data-device={d.name}>
      <div className="flex flex-wrap items-start gap-3">
        <Icon aria-hidden className="mt-1 size-5 text-fg-muted" />
        <div className="min-w-0 flex-1">
          <CardTitle dir="auto">{d.name}</CardTitle>
          <CardDescription>
            {t(`devices.kind.${d.kind}`)} · {t(`devices.os.${d.os}`)}
            {d.osVersion && <span dir="ltr"> {d.osVersion}</span>}
            {d.source === 'agent' && ` · ${t('devices.fromAgent')}`}
          </CardDescription>
          <p className="mt-1 text-sm" data-progress>
            {t('devices.progress', { done, total: d.checks.length, failed })}
          </p>
          <p className={`text-xs ${d.reviewDue ? 'text-warn' : 'text-fg-muted'}`}>
            {d.reviewedAt
              ? t('devices.reviewed', { date: fmt.date(d.reviewedAt) })
              : t('devices.neverReviewed')}
            {d.reviewDue && d.reviewedAt && ` · ${t('devices.reviewDue')}`}
          </p>
        </div>
        <div className="flex gap-2">
          {!editing && (
            <Button size="sm" onClick={() => (setEditing(true), setSaved(false))}>
              {t('devices.edit')}
            </Button>
          )}
          {confirmRemove ? (
            <Button
              size="sm"
              variant="danger"
              onClick={() => void guarded(() => api.del(`/devices/${d.id}`))}
              aria-label={t('devices.removeConfirm', { name: d.name })}
            >
              {t('devices.removeConfirm', { name: d.name })}
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(true)}>
              <Trash2 aria-hidden className="size-4" />
              {t('devices.remove')}
            </Button>
          )}
        </div>
      </div>
      {saved && <Alert tone="ok">{t('devices.saved')}</Alert>}
      {editing ? (
        <GuidedChecks
          d={d}
          onSave={async (posture) => {
            const ok = await guarded(() => api.patch(`/devices/${d.id}`, { posture, reviewed: true }));
            if (ok) {
              setEditing(false);
              setSaved(true);
            }
          }}
        />
      ) : (
        <ul className="grid gap-1 text-sm sm:grid-cols-2">
          {d.checks.map((c) => {
            const A = ANSWER_ICON[c.answer];
            return (
              <li
                key={c.check}
                className="flex items-start gap-2"
                data-check={c.check}
                data-answer={c.answer}
              >
                <A aria-hidden className={`mt-0.5 size-4 shrink-0 ${ANSWER_TONE[c.answer]}`} />
                <span>
                  {t(`devices.checks.${c.check}.q`)}{' '}
                  <span className="sr-only">{t(`devices.answer.${c.answer}`)}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function GuidedChecks({ d, onSave }: { d: Device; onSave: (p: DevicePosture) => Promise<void> }) {
  const { t } = useTranslation();
  const [answers, setAnswers] = useState<Record<DeviceCheck, DeviceAnswer>>(
    () => Object.fromEntries(d.checks.map((c) => [c.check, c.answer])) as Record<DeviceCheck, DeviceAnswer>,
  );
  const how = (check: DeviceCheck) =>
    t(`devices.checks.${check}.how.${d.os}`, {
      defaultValue: t(`devices.checks.${check}.how.generic`),
    });
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave(answers);
      }}
    >
      {d.checks.map(({ check }) => (
        <fieldset key={check} className="space-y-1" data-question={check}>
          <legend className="text-sm font-medium">{t(`devices.checks.${check}.q`)}</legend>
          <div className="flex flex-wrap gap-4">
            {DEVICE_ANSWERS.map((a) => (
              <label key={a} className="flex items-center gap-1.5 text-sm">
                <input
                  type="radio"
                  className="size-4 accent-brand-700"
                  name={`${d.id}-${check}`}
                  checked={answers[check] === a}
                  onChange={() => setAnswers((x) => ({ ...x, [check]: a }))}
                />
                {t(`devices.answer.${a}`)}
              </label>
            ))}
          </div>
          <details className="text-xs text-fg-muted">
            <summary className="cursor-pointer">{t('devices.how')}</summary>
            <p className="mt-1">{how(check)}</p>
          </details>
        </fieldset>
      ))}
      <Button type="submit">{t('devices.save')}</Button>
    </form>
  );
}
