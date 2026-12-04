import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Bell, Send, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  parseAppriseUrl,
  ROUTE_GROUPS,
  SEVERITIES,
  type Channel,
  type ChannelList,
  type ChannelType,
  type RouteGroup,
  type Severity,
} from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { deviceLabel, needsInstall, pushSupported, PushSetupError, subscribePush } from '../../lib/push.ts';
import { useFormat } from '../../lib/format.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Select } from '../../components/ui/select.tsx';

const KEY = ['notification-channels'] as const;

/** Notification channels (PLAN §2.11, ADR 0016). */
export function NotificationsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: KEY,
    staleTime: 0, // availability changes on the Privacy page
    queryFn: () => api.get<ChannelList>('/notifications/channels'),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const available = q.data?.available ?? [];
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('notifications.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('notifications.intro')}</p>
      </div>
      <ErrorMessage error={q.error} />
      {q.data && available.length === 0 && (
        <Alert tone="info">
          {t('notifications.noneAvailable')}{' '}
          <Link to="/settings/privacy" className="font-medium underline">
            {t('nav.privacy')}
          </Link>
        </Alert>
      )}
      {q.data && q.data.channels.length > 0 && (
        <Card className="space-y-2">
          <CardTitle>{t('notifications.channels')}</CardTitle>
          <ul className="divide-y divide-border">
            {q.data.channels.map((c) => (
              <ChannelRow key={c.id} c={c} onChange={refresh} />
            ))}
          </ul>
        </Card>
      )}
      {available.length > 0 && <AddChannel available={available} onAdded={refresh} />}
    </div>
  );
}

function ChannelRow({ c, onChange }: { c: Channel; onChange: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<{ ok: boolean; error: string | null } | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await onChange();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <li className="space-y-2 py-3" data-channel={c.type}>
      <div className="flex flex-wrap items-center gap-3">
        <Bell aria-hidden className="size-4 text-fg-muted" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {c.name}{' '}
            <span className="text-sm font-normal text-fg-muted">· {t(`notifications.type.${c.type}`)}</span>
          </p>
          <p className="truncate text-xs text-fg-muted" dir="ltr">
            {c.target}
          </p>
          <p className="text-xs text-fg-muted">
            {t('notifications.minSeverityShort', { level: t(`notifications.severity.${c.minSeverity}`) })}
            {' · '}
            {t(`notifications.detail.${c.detail}`)}
            {c.lastSentAt && ` · ${t('notifications.lastSent', { when: fmt.dateTime(c.lastSentAt) })}`}
          </p>
          {c.lastError && (
            <p className="text-xs text-danger">{t('notifications.lastError', { code: c.lastError })}</p>
          )}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            role="switch"
            className="size-4 accent-brand-700"
            checked={c.enabled}
            onChange={() =>
              void run(() => api.patch(`/notifications/channels/${c.id}`, { enabled: !c.enabled }))
            }
          />
          {t('notifications.enabled')}
        </label>
        <Button
          variant="secondary"
          size="sm"
          onClick={() =>
            void run(async () => setResult(await api.post(`/notifications/channels/${c.id}/test`)))
          }
        >
          <Send aria-hidden className="size-4 rtl:-scale-x-100" />
          {t('notifications.test')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={t('notifications.remove', { name: c.name })}
          onClick={() => void run(() => api.del(`/notifications/channels/${c.id}`))}
        >
          <Trash2 aria-hidden className="size-4" />
        </Button>
      </div>
      <ChannelRouting c={c} run={run} />
      {result && (
        <Alert tone={result.ok ? 'ok' : 'danger'}>
          {result.ok
            ? t('notifications.testOk')
            : t('notifications.testFailed', { code: result.error ?? '' })}
        </Alert>
      )}
      <ErrorMessage error={error} />
    </li>
  );
}

function AddChannel({ available, onAdded }: { available: ChannelType[]; onAdded: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [type, setType] = useState<ChannelType>(available[0]!);
  const [name, setName] = useState('');
  const [minSeverity, setMinSeverity] = useState<Severity>('warning');
  const [detail, setDetail] = useState<'minimal' | 'full'>('minimal');
  const [f, setF] = useState<Record<string, string>>({ server: 'https://ntfy.sh' });
  const [error, setError] = useState<unknown>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const field = (k: string) => ({
    value: f[k] ?? '',
    onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }),
  });
  const opt = (k: string) => (f[k] ? { [k]: f[k] } : {});
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setPushError(null);
    let push: Awaited<ReturnType<typeof subscribePush>> | null = null;
    if (type === 'webpush') {
      try {
        push = await subscribePush();
      } catch (err) {
        if (err instanceof PushSetupError) return setPushError(err.code);
        return setError(err);
      }
    }
    const config = push
      ? { type: 'webpush' as const, ...push, device: deviceLabel() }
      : type === 'ntfy'
        ? { type, server: f.server || 'https://ntfy.sh', topic: f.topic, ...opt('token') }
        : type === 'webhook'
          ? { type, url: f.url, ...opt('secret') }
          : type === 'telegram'
            ? { type, token: f.token, chatId: f.chatId }
            : type === 'gotify'
              ? { type, server: f.server, token: f.token }
              : type === 'discord' || type === 'slack'
                ? { type, url: f.url }
                : type === 'matrix'
                  ? { type, server: f.server, roomId: f.roomId, token: f.token }
                  : { type, to: f.to };
    try {
      await api.post('/notifications/channels', {
        name: name || (push ? deviceLabel() : t(`notifications.type.${type}`)),
        minSeverity,
        detail,
        config,
      });
      setName('');
      setF({ server: 'https://ntfy.sh' });
      await onAdded();
    } catch (err) {
      setError(err);
    }
  };
  return (
    <Card>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <CardTitle>{t('notifications.add')}</CardTitle>
          <CardDescription>{t('notifications.addHelp')}</CardDescription>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('notifications.apprise')} help={t('notifications.appriseHelp')}>
            <Input
              dir="ltr"
              autoComplete="off"
              placeholder="discord://… · gotify://… · ntfy://…"
              onChange={(e) => {
                const cfg = parseAppriseUrl(e.target.value);
                if (!cfg || !available.includes(cfg.type)) return;
                const { type: ty, ...rest } = cfg;
                setType(ty);
                setF(Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, String(v)])));
              }}
            />
          </Field>
          <Field label={t('notifications.typeLabel')}>
            <Select value={type} onChange={(e) => setType(e.target.value as ChannelType)}>
              {available.map((x) => (
                <option key={x} value={x}>
                  {t(`notifications.type.${x}`)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('notifications.name')}>
            <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </Field>
          {type === 'ntfy' && (
            <>
              <Field label={t('notifications.ntfyServer')}>
                <Input dir="ltr" inputMode="url" {...field('server')} required />
              </Field>
              <Field label={t('notifications.ntfyTopic')} help={t('notifications.ntfyTopicHelp')}>
                <Input dir="ltr" {...field('topic')} required pattern="[A-Za-z0-9_\-]{1,64}" />
              </Field>
              <Field label={t('notifications.ntfyToken')} help={t('notifications.secretHelp')}>
                <Input dir="ltr" type="password" autoComplete="off" {...field('token')} />
              </Field>
            </>
          )}
          {type === 'webhook' && (
            <>
              <Field label={t('notifications.webhookUrl')}>
                <Input dir="ltr" inputMode="url" {...field('url')} required />
              </Field>
              <Field label={t('notifications.webhookSecret')} help={t('notifications.webhookSecretHelp')}>
                <Input dir="ltr" type="password" autoComplete="off" {...field('secret')} />
              </Field>
            </>
          )}
          {type === 'telegram' && (
            <>
              <Field label={t('notifications.telegramToken')} help={t('notifications.secretHelp')}>
                <Input dir="ltr" type="password" autoComplete="off" {...field('token')} required />
              </Field>
              <Field label={t('notifications.telegramChat')}>
                <Input dir="ltr" {...field('chatId')} required />
              </Field>
            </>
          )}
          {type === 'gotify' && (
            <>
              <Field label={t('notifications.gotifyServer')}>
                <Input dir="ltr" inputMode="url" {...field('server')} required />
              </Field>
              <Field label={t('notifications.gotifyToken')} help={t('notifications.secretHelp')}>
                <Input dir="ltr" type="password" autoComplete="off" {...field('token')} required />
              </Field>
            </>
          )}
          {(type === 'discord' || type === 'slack') && (
            <Field label={t(`notifications.${type}Url`)} help={t('notifications.secretHelp')}>
              <Input dir="ltr" type="password" autoComplete="off" {...field('url')} required />
            </Field>
          )}
          {type === 'matrix' && (
            <>
              <Field label={t('notifications.matrixServer')}>
                <Input dir="ltr" inputMode="url" {...field('server')} required />
              </Field>
              <Field label={t('notifications.matrixRoom')} help={t('notifications.matrixRoomHelp')}>
                <Input dir="ltr" {...field('roomId')} required />
              </Field>
              <Field label={t('notifications.matrixToken')} help={t('notifications.secretHelp')}>
                <Input dir="ltr" type="password" autoComplete="off" {...field('token')} required />
              </Field>
            </>
          )}
          {type === 'webpush' && (
            <div className="space-y-2 text-sm sm:col-span-2" data-testid="webpush-help">
              <p>{t('notifications.webpushHelp')}</p>
              {!pushSupported() && <Alert tone="warn">{t('notifications.webpushUnsupported')}</Alert>}
              {needsInstall() && <Alert tone="info">{t('notifications.webpushInstall')}</Alert>}
            </div>
          )}
          {type === 'email' && (
            <Field label={t('notifications.emailTo')}>
              <Input dir="ltr" type="email" {...field('to')} required />
            </Field>
          )}
          <Field label={t('notifications.minSeverity')}>
            <Select value={minSeverity} onChange={(e) => setMinSeverity(e.target.value as Severity)}>
              {SEVERITIES.map((s) => (
                <option key={s} value={s}>
                  {t(`notifications.severity.${s}`)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('notifications.detailLabel')} help={t(`notifications.detailHelp.${detail}`)}>
            <Select value={detail} onChange={(e) => setDetail(e.target.value as 'minimal' | 'full')}>
              <option value="minimal">{t('notifications.detail.minimal')}</option>
              <option value="full">{t('notifications.detail.full')}</option>
            </Select>
          </Field>
        </div>
        <ErrorMessage error={error} />
        {pushError && <Alert tone="warn">{t(`notifications.webpushError.${pushError}`)}</Alert>}
        <Button type="submit" disabled={type === 'webpush' && !pushSupported()}>
          {t(type === 'webpush' ? 'notifications.webpushSubmit' : 'notifications.addSubmit')}
        </Button>
      </form>
    </Card>
  );
}

/** Routing and quiet hours for one channel (ADR 0016 amendment). */
function ChannelRouting({ c, run }: { c: Channel; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useTranslation();
  const [start, setStart] = useState(c.quietHours?.start ?? '22:00');
  const [end, setEnd] = useState(c.quietHours?.end ?? '07:00');
  const [critical, setCritical] = useState(c.quietHours?.allowCritical ?? true);
  const patch = (body: object) => void run(() => api.patch(`/notifications/channels/${c.id}`, body));
  const toggleRoute = (g: RouteGroup) =>
    patch({ routes: c.routes.includes(g) ? c.routes.filter((r) => r !== g) : [...c.routes, g] });
  return (
    <details className="ms-7 text-sm" data-routing={c.id}>
      <summary className="cursor-pointer text-fg-muted">
        {t('notifications.routing.summary', { count: c.routes.length })}
        {c.quietHours &&
          ` · ${t('notifications.quiet.short', { start: c.quietHours.start, end: c.quietHours.end })}`}
      </summary>
      <div className="mt-2 space-y-3">
        <fieldset className="space-y-1">
          <legend className="font-medium">{t('notifications.routing.title')}</legend>
          {ROUTE_GROUPS.map((g) => (
            <label key={g} className="flex items-center gap-2">
              <input
                type="checkbox"
                className="size-4 accent-brand-700"
                checked={c.routes.includes(g)}
                onChange={() => toggleRoute(g)}
              />
              {t(`notifications.routing.group.${g}`)}
            </label>
          ))}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="font-medium">{t('notifications.quiet.title')}</legend>
          <p className="text-xs text-fg-muted">{t('notifications.quiet.help')}</p>
          <div className="flex flex-wrap items-end gap-3">
            <Field label={t('notifications.quiet.start')}>
              <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} className="w-32" />
            </Field>
            <Field label={t('notifications.quiet.end')}>
              <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} className="w-32" />
            </Field>
            <label className="flex items-center gap-2 pb-2">
              <input
                type="checkbox"
                className="size-4 accent-brand-700"
                checked={critical}
                onChange={(e) => setCritical(e.target.checked)}
              />
              {t('notifications.quiet.allowCritical')}
            </label>
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => patch({ quietHours: { start, end, allowCritical: critical } })}
            >
              {t('notifications.quiet.save')}
            </Button>
            {c.quietHours && (
              <Button size="sm" variant="ghost" onClick={() => patch({ quietHours: null })}>
                {t('notifications.quiet.off')}
              </Button>
            )}
          </div>
        </fieldset>
      </div>
    </details>
  );
}
