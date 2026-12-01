import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Router, ShieldAlert, Trash2, Wifi } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  RISKY_PORTS,
  TRISTATE,
  WIFI_SECURITY,
  type Network,
  type NetworkList,
  type NetDevice,
  type RouterSettings,
  type WifiSettings,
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

/** Home network: networks, consent, agents and devices (PLAN §2.6, ADR 0024). */
export function NetworkPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe();
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<(() => Promise<void>) | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const q = useQuery({ queryKey: keys.networks, queryFn: () => api.get<NetworkList>('/networks') });

  const guarded = async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: keys.networks });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reauth_required') setPending(() => fn);
      else setError(e);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('network.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('network.intro')}</p>
      </div>
      <ErrorMessage error={error ?? q.error} />
      {pending && me.data && (
        <ReauthPanel
          hasPasskey={me.data.security.passkeys.length > 0}
          hasPassword={me.data.security.totpEnabled}
          onDone={() => {
            const fn = pending;
            setPending(null);
            void guarded(fn);
          }}
        />
      )}
      {code && (
        <Alert tone="warn">
          <strong className="block">{t('network.agent.codeTitle')}</strong>
          {t('network.agent.codeBody')}
          <code
            dir="ltr"
            data-testid="agent-code"
            className="mt-2 block break-all rounded bg-surface-muted p-2 text-xs"
          >
            {code}
          </code>
          <code dir="ltr" className="mt-2 block break-all text-xs">
            hirz-agent enroll --server {window.location.origin} --code-file ./code.txt
          </code>
        </Alert>
      )}
      {q.data?.networks.map((n) => (
        <NetworkCard key={n.id} n={n} guarded={guarded} onCode={(c) => setCode(c)} />
      ))}
      {q.data && <AddNetwork guarded={guarded} first={q.data.networks.length === 0} />}
    </div>
  );
}

function AddNetwork({
  guarded,
  first,
}: {
  guarded: (fn: () => Promise<void>) => Promise<void>;
  first: boolean;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [cidr, setCidr] = useState('192.168.1.0/24');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void guarded(async () => {
      await api.post('/networks', { name, cidrs: cidr.split(/[\s,]+/).filter(Boolean) });
      setName('');
    });
  };
  return (
    <Card className="space-y-3">
      <CardTitle>{t(first ? 'network.add.firstTitle' : 'network.add.title')}</CardTitle>
      <CardDescription>{t('network.add.intro')}</CardDescription>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Field label={t('network.add.name')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
        </Field>
        <Field label={t('network.add.cidrs')} help={t('network.add.cidrsHelp')}>
          <Input value={cidr} onChange={(e) => setCidr(e.target.value)} dir="ltr" required />
        </Field>
        <div>
          <Button type="submit" size="sm">
            {t('network.add.submit')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function NetworkCard({
  n,
  guarded,
  onCode,
}: {
  n: Network;
  guarded: (fn: () => Promise<void>) => Promise<void>;
  onCode: (code: string) => void;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [agentName, setAgentName] = useState('');
  const unknown = n.devices.filter((d) => d.trusted !== true).length;
  return (
    <Card className="space-y-4" data-network={n.name}>
      <div className="flex flex-wrap items-start gap-2">
        <Wifi aria-hidden className="mt-1 size-5 text-brand-700 dark:text-brand-500" />
        <div className="flex-1">
          <CardTitle>{n.name}</CardTitle>
          <CardDescription>
            <span dir="ltr">{n.cidrs.join(', ')}</span>
            {' · '}
            {t(n.ownerType === 'household' ? 'network.ownerHousehold' : 'network.ownerUser')}
          </CardDescription>
        </div>
        {n.canManage && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('network.remove', { name: n.name })}
            onClick={() => void guarded(() => api.del(`/networks/${n.id}`))}
          >
            <Trash2 aria-hidden className="size-4" />
          </Button>
        )}
      </div>

      {!n.consentAt ? (
        <div className="space-y-2 rounded-xl border border-warn/40 p-3 text-sm" data-testid="consent">
          <p className="font-medium">{t('network.consent.title')}</p>
          <p>{t('network.consent.body', { cidrs: n.cidrs.join(', ') })}</p>
          {n.canManage ? (
            <Button
              size="sm"
              onClick={() => void guarded(() => api.post(`/networks/${n.id}/consent`, { confirm: true }))}
            >
              {t('network.consent.confirm')}
            </Button>
          ) : (
            <p className="text-fg-muted">{t('network.consent.askAdmin')}</p>
          )}
        </div>
      ) : (
        <p className="text-xs text-fg-muted">
          {t('network.consent.given', { when: fmt.dateTime(n.consentAt) })}
        </p>
      )}

      <section className="space-y-2" aria-label={t('network.agent.title')}>
        <h3 className="font-medium">{t('network.agent.title')}</h3>
        {n.agents.length === 0 && <p className="text-sm text-fg-muted">{t('network.agent.none')}</p>}
        <ul className="space-y-1 text-sm">
          {n.agents.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2" data-agent={a.name}>
              <Router aria-hidden className="size-4 text-fg-muted" />
              <span className="font-medium">{a.name}</span>
              <span className={a.offline ? 'text-warn' : 'text-fg-muted'}>
                {!a.enrolled
                  ? t('network.agent.waiting')
                  : a.offline
                    ? t('network.agent.offline')
                    : a.lastReportAt
                      ? t('network.agent.lastReport', { when: fmt.dateTime(a.lastReportAt) })
                      : t('network.agent.enrolled')}
              </span>
              {a.version && (
                <span className="text-xs text-fg-muted" dir="ltr">
                  {a.version} · {a.platform}
                </span>
              )}
              {n.canManage && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="ms-auto"
                  onClick={() => void guarded(() => api.del(`/networks/${n.id}/agents/${a.id}`))}
                >
                  {t('network.agent.revoke')}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {n.canManage && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void guarded(async () => {
                const r = await api.post<{ enrollCode: string }>(`/networks/${n.id}/agents`, {
                  name: agentName,
                });
                onCode(r.enrollCode);
                setAgentName('');
              });
            }}
          >
            <div className="min-w-48 flex-1">
              <Field label={t('network.agent.name')}>
                <Input
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  maxLength={80}
                  required
                />
              </Field>
            </div>
            <Button type="submit" size="sm" variant="secondary">
              {t('network.agent.add')}
            </Button>
          </form>
        )}
      </section>

      {n.router && <RouterSection r={n.router} />}

      <RouterSettingsSection
        n={n}
        onSave={(s) => void guarded(() => api.put(`/networks/${n.id}/router-settings`, s))}
      />

      <OutsideSection n={n} guarded={guarded} />

      <WifiSection n={n} onSave={(w) => void guarded(() => api.put(`/networks/${n.id}/wifi`, w))} />

      {n.devices.length > 0 && (
        <section className="space-y-2" aria-label={t('network.devices.title')}>
          <h3 className="font-medium">
            {t('network.devices.title')}{' '}
            <span className="text-sm font-normal text-fg-muted">
              {t('network.devices.summary', { count: n.devices.length, unknown })}
            </span>
          </h3>
          <ul className="divide-y divide-border">
            {n.devices.map((d) => (
              <DeviceRow
                key={d.id}
                d={d}
                canManage={n.canManage}
                onTrust={(trusted) =>
                  void guarded(() => api.patch(`/networks/${n.id}/devices/${d.id}`, { trusted }))
                }
              />
            ))}
          </ul>
        </section>
      )}
    </Card>
  );
}

function DeviceRow({
  d,
  canManage,
  onTrust,
}: {
  d: NetDevice;
  canManage: boolean;
  onTrust: (trusted: boolean | null) => void;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  return (
    <li className="space-y-1 py-2 text-sm" data-device={d.ip}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium" dir="ltr">
          {d.hostname ?? d.ip}
        </span>
        <span className="text-xs text-fg-muted" dir="ltr">
          {[d.hostname ? d.ip : null, d.mac, d.vendor].filter(Boolean).join(' · ')}
        </span>
        {d.privateMac && <span className="text-xs text-fg-muted">{t('network.devices.privateMac')}</span>}
        <span
          className={`rounded-full border px-2 py-0.5 text-xs ${d.trusted === true ? 'border-ok/50 text-ok' : d.trusted === false ? 'border-danger/50 text-danger' : 'border-warn/50 text-warn'}`}
        >
          {t(
            d.trusted === true
              ? 'network.devices.trusted'
              : d.trusted === false
                ? 'network.devices.untrusted'
                : 'network.devices.unreviewed',
          )}
        </span>
        {canManage && (
          <span className="ms-auto flex gap-1">
            {d.trusted !== true && (
              <Button size="sm" variant="secondary" onClick={() => onTrust(true)}>
                {t('network.devices.markTrusted')}
              </Button>
            )}
            {d.trusted !== false && (
              <Button size="sm" variant="ghost" onClick={() => onTrust(false)}>
                {t('network.devices.markUntrusted')}
              </Button>
            )}
          </span>
        )}
      </div>
      <p className="text-xs text-fg-muted">
        {t('network.devices.seen', { first: fmt.date(d.firstSeen), last: fmt.dateTime(d.lastSeen) })}
        {d.openPorts.length > 0 && (
          <>
            {' · '}
            {t('network.devices.ports')} <span dir="ltr">{d.openPorts.join(', ')}</span>
          </>
        )}
      </p>
      {d.riskyPorts.length > 0 && (
        <p className="flex gap-1 text-xs text-danger">
          <ShieldAlert aria-hidden className="size-4 shrink-0" />
          {t('network.devices.risky', {
            services: d.riskyPorts.map((p) => `${RISKY_PORTS[p] ?? p} (${p})`).join(', '),
          })}
        </p>
      )}
    </li>
  );
}

function RouterSection({ r }: { r: NonNullable<Network['router']> }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const open = r.mappings.filter((m) => m.enabled);
  const model = [r.manufacturer, r.model].filter(Boolean).join(' ');
  return (
    <section className="space-y-2 text-sm" aria-label={t('network.router.title')}>
      <h3 className="flex items-center gap-2 font-medium">
        <Router aria-hidden className="size-4" />
        {t('network.router.title')}{' '}
        <span className="text-sm font-normal text-fg-muted" dir="ltr">
          {[r.name, model, r.ip].filter(Boolean).join(' · ')}
        </span>
      </h3>
      <p className="text-xs text-fg-muted">{t('network.router.checked', { when: fmt.dateTime(r.at) })}</p>
      {r.dnsServers.length > 0 && (
        <p className="text-xs text-fg-muted">
          {t('network.router.dns')} <span dir="ltr">{r.dnsServers.join(', ')}</span>
        </p>
      )}
      {r.upnp ? (
        <p className="flex gap-1 text-xs text-warn">
          <ShieldAlert aria-hidden className="size-4 shrink-0" />
          {t('network.router.upnpOn')}
        </p>
      ) : (
        <p className="text-xs text-ok">{t('network.router.upnpOff')}</p>
      )}
      {open.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs text-danger">{t('network.router.mappings', { count: open.length })}</p>
          <ul className="space-y-0.5 text-xs" dir="ltr">
            {open.map((m) => (
              <li key={`${m.protocol}:${m.externalPort}`}>
                {m.protocol} {m.externalPort} → {m.internalClient}:{m.internalPort}
                {m.description && <span className="text-fg-muted"> · {m.description}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function WifiSection({ n, onSave }: { n: Network; onSave: (w: WifiSettings) => void }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const current: WifiSettings = {
    security: n.wifi.security,
    wps: n.wifi.wps,
    guestNetwork: n.wifi.guestNetwork,
  };
  const set = <K extends keyof WifiSettings>(k: K, v: WifiSettings[K]) => onSave({ ...current, [k]: v });
  const d = n.wifi.detected;
  return (
    <section className="space-y-2 text-sm" aria-label={t('network.wifi.title')}>
      <h3 className="font-medium">{t('network.wifi.title')}</h3>
      <p className="text-xs text-fg-muted">{t('network.wifi.intro')}</p>
      {d && (
        <p className="text-xs text-fg-muted">
          {t('network.wifi.detected', {
            ssid: d.ssid,
            security: t(`network.wifi.security.${d.security}`),
            when: fmt.dateTime(d.at),
          })}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('network.wifi.securityLabel')}>
          <Select
            value={current.security}
            disabled={!n.canManage}
            onChange={(e) => set('security', e.target.value as WifiSettings['security'])}
          >
            {WIFI_SECURITY.map((v) => (
              <option key={v} value={v}>
                {t(`network.wifi.security.${v}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('network.wifi.wpsLabel')}>
          <Select
            value={current.wps}
            disabled={!n.canManage}
            onChange={(e) => set('wps', e.target.value as WifiSettings['wps'])}
          >
            {TRISTATE.map((v) => (
              <option key={v} value={v}>
                {t(`network.wifi.tristate.${v}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('network.wifi.guestLabel')} help={t('network.wifi.guestHelp')}>
          <Select
            value={current.guestNetwork}
            disabled={!n.canManage}
            onChange={(e) => set('guestNetwork', e.target.value as WifiSettings['guestNetwork'])}
          >
            {TRISTATE.map((v) => (
              <option key={v} value={v}>
                {t(`network.wifi.tristate.${v}`)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </section>
  );
}

/** yyyy-mm-dd in UTC for a date input, and back (noon UTC, so no time zone moves the day). */
const toDateInput = (ms: number | null) => (ms === null ? '' : new Date(ms).toISOString().slice(0, 10));
const fromDateInput = (v: string) => (v ? Date.parse(`${v}T12:00:00Z`) : null);

function RouterSettingsSection({ n, onSave }: { n: Network; onSave: (s: RouterSettings) => void }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const cur = n.routerSettings;
  const set = <K extends keyof RouterSettings>(k: K, v: RouterSettings[K]) => onSave({ ...cur, [k]: v });
  const p = n.publicIp;
  return (
    <section className="space-y-2 text-sm" aria-label={t('network.routerSettings.title')}>
      <h3 className="font-medium">{t('network.routerSettings.title')}</h3>
      {p && (
        <p className="text-xs text-fg-muted" data-public-ip>
          {p.ip ? (
            <>
              {t('network.routerSettings.publicIp')} <span dir="ltr">{p.ip}</span>
              {' · '}
              {t('network.routerSettings.seen', { when: fmt.dateTime(p.at) })}
            </>
          ) : null}
          {p.doubleNat && <span className="block">{t('network.routerSettings.doubleNat')}</span>}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field
          label={t('network.routerSettings.remoteAdmin')}
          help={t('network.routerSettings.remoteAdminHelp')}
        >
          <Select
            value={cur.remoteAdmin}
            disabled={!n.canManage}
            onChange={(e) => set('remoteAdmin', e.target.value as RouterSettings['remoteAdmin'])}
          >
            {TRISTATE.map((v) => (
              <option key={v} value={v}>
                {t(`network.wifi.tristate.${v}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('network.routerSettings.autoUpdate')}>
          <Select
            value={cur.autoUpdate}
            disabled={!n.canManage}
            onChange={(e) => set('autoUpdate', e.target.value as RouterSettings['autoUpdate'])}
          >
            {TRISTATE.map((v) => (
              <option key={v} value={v}>
                {t(`network.wifi.tristate.${v}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('network.routerSettings.firmware')} help={t('network.routerSettings.firmwareHelp')}>
          <Input
            type="date"
            max={toDateInput(Date.now())}
            value={toDateInput(cur.firmwareUpdatedAt)}
            disabled={!n.canManage}
            onChange={(e) => set('firmwareUpdatedAt', fromDateInput(e.target.value))}
          />
        </Field>
      </div>
    </section>
  );
}

function OutsideSection({ n, guarded }: { n: Network; guarded: (fn: () => Promise<void>) => Promise<void> }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [code, setCode] = useState<string | null>(null);
  const o = n.outside;
  const consented = o.target !== null && o.consentIp === o.target;
  const r = o.result;
  return (
    <section className="space-y-2 text-sm" aria-label={t('network.outside.title')} data-outside>
      <h3 className="font-medium">{t('network.outside.title')}</h3>
      <p className="text-xs text-fg-muted">{t('network.outside.intro')}</p>
      {r && (
        <div className={r.openPorts.length ? 'text-danger' : 'text-ok'} data-outside-result>
          <p className="text-xs">
            {t(r.via === 'server' ? 'network.outside.checkedServer' : 'network.outside.checkedManual', {
              when: fmt.dateTime(r.at),
            })}{' '}
            {r.openPorts.length === 0
              ? t('network.outside.noneOpen')
              : t('network.outside.open', { count: r.openPorts.length })}
          </p>
          {r.openPorts.length > 0 && (
            <p className="text-xs" dir="ltr">
              {r.openPorts.map((p) => (RISKY_PORTS[p] ? `${p} (${RISKY_PORTS[p]})` : String(p))).join(', ')}
            </p>
          )}
        </div>
      )}
      {o.target === null ? (
        <p className="text-xs text-fg-muted">{t('network.outside.noAddress')}</p>
      ) : !consented ? (
        n.canManage ? (
          <div className="space-y-2">
            <p className="text-xs">
              {t('network.outside.confirmBody')} <strong dir="ltr">{o.target}</strong>
            </p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void guarded(() => api.post(`/networks/${n.id}/outside/consent`, { ip: o.target }))
              }
            >
              {t('network.outside.confirm')}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-fg-muted">{t('network.outside.askAdmin')}</p>
        )
      ) : (
        n.canManage && (
          <div className="space-y-2">
            <p className="text-xs text-fg-muted">
              {t('network.outside.target')} <span dir="ltr">{o.target}</span>
            </p>
            {o.serverBlocked === null ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void guarded(() => api.post(`/networks/${n.id}/outside/check`))}
              >
                {t('network.outside.checkNow')}
              </Button>
            ) : (
              <p className="text-xs text-fg-muted">{t(`network.outside.blocked.${o.serverBlocked}`)}</p>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void guarded(async () => {
                  const res = await api.post<{ code: string }>(`/networks/${n.id}/outside/code`);
                  setCode(res.code);
                })
              }
            >
              {t('network.outside.getCode')}
            </Button>
            {code && (
              <Alert tone="warn">
                <strong className="block">{t('network.outside.codeTitle')}</strong>
                {t('network.outside.codeBody')}
                <code
                  dir="ltr"
                  data-testid="outside-code"
                  className="mt-2 block break-all rounded bg-surface-muted p-2 text-xs"
                >
                  {code}
                </code>
                <code dir="ltr" className="mt-2 block break-all rounded bg-surface-muted p-2 text-xs">
                  {`hirz-agent outside --server ${window.location.origin} --code-file outside-code.txt`}
                </code>
              </Alert>
            )}
          </div>
        )
      )}
    </section>
  );
}
