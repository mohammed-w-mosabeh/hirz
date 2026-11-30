import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Terminal } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { CliDeviceList } from '@hirz/shared';
import { api, ApiError } from '../../lib/api.ts';
import { useFormat } from '../../lib/format.ts';
import { useMe } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { VaultError, vaultWorker } from '../passwords/vaultClient.ts';
import { ReauthPanel } from './ReauthPanel.tsx';

const devicesKey = ['cli-devices'] as const;
const b64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/**
 * Command-line devices (ADR 0020). The enrolment code = server token + a device key generated here. The
 * device key never goes to the server: it wraps the Client Secret in the worker and is shown once.
 */
export function CliPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const qc = useQueryClient();
  const me = useMe();
  const devices = useQuery({ queryKey: devicesKey, queryFn: () => api.get<CliDeviceList>('/cli/devices') });
  const [name, setName] = useState('');
  const [code, setCode] = useState<{ code: string; withKey: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<(() => Promise<void>) | null>(null);
  if (!me.data) return null;
  const { user, security } = me.data;

  const guarded = async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: devicesKey });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reauth_required') setPending(() => fn);
      else setError(e);
    }
  };

  const create = (e: FormEvent) => {
    e.preventDefault();
    const deviceKey = crypto.getRandomValues(new Uint8Array(32));
    void guarded(async () => {
      let wrapped: string | undefined;
      try {
        // Only works while the vault is unlocked in this tab (Passwords page).
        const r = await vaultWorker.call<{ wrapped: string; salt: string | null }>({
          op: 'wrap',
          kind: 'device',
          secret: deviceKey,
          userId: user.id,
        });
        wrapped = r.wrapped;
      } catch (err) {
        if (!(err instanceof VaultError && err.code === 'locked')) throw err;
      }
      const res = await api.post<{ enrollToken: string }>('/cli/devices', {
        name,
        ...(wrapped ? { wrapped } : {}),
      });
      setCode({ code: `${res.enrollToken}.${b64url(deviceKey)}`, withKey: !!wrapped });
      setCopied(false);
      setName('');
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('cli.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('cli.intro')}</p>
      </div>
      <ErrorMessage error={error} />
      {pending && (
        <ReauthPanel
          hasPasskey={security.passkeys.length > 0}
          hasPassword={security.totpEnabled}
          onDone={() => {
            const fn = pending;
            setPending(null);
            void guarded(fn);
          }}
        />
      )}

      <Card>
        <CardTitle>{t('cli.add.title')}</CardTitle>
        <CardDescription>{t('cli.add.intro')}</CardDescription>
        {code && (
          <div className="mt-3 space-y-2">
            <Alert tone={code.withKey ? 'ok' : 'warn'}>
              {t(code.withKey ? 'cli.add.codeWithKey' : 'cli.add.codeNoKey')}
            </Alert>
            <code
              dir="ltr"
              data-testid="enroll-code"
              className="block break-all rounded-lg bg-surface-muted p-3 font-mono text-sm"
            >
              {code.code}
            </code>
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                await navigator.clipboard.writeText(code.code);
                setCopied(true);
              }}
            >
              {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
              {t(copied ? 'common.copied' : 'common.copy')}
            </Button>
            <p className="text-sm text-fg-muted">{t('cli.add.next')}</p>
            <code dir="ltr" className="block rounded-lg bg-surface-muted p-3 font-mono text-sm">
              hirz login --server {window.location.origin}
            </code>
          </div>
        )}
        <form onSubmit={create} className="mt-4 flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <Field label={t('cli.add.name')} help={t('cli.add.nameHelp')}>
              <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} required />
            </Field>
          </div>
          <Button type="submit" disabled={!name.trim()}>
            <Terminal aria-hidden className="size-4" />
            {t('cli.add.submit')}
          </Button>
        </form>
      </Card>

      <Card>
        <CardTitle>{t('cli.list.title')}</CardTitle>
        {devices.data?.devices.length === 0 && (
          <p className="mt-2 text-sm text-fg-muted">{t('cli.list.none')}</p>
        )}
        <ul className="mt-2 divide-y divide-border text-sm">
          {devices.data?.devices.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-3 py-3" data-testid="cli-device">
              <div className="min-w-40 flex-1">
                <span className="font-medium">{d.name}</span>
                <span className="block text-fg-muted">
                  {d.enrolled ? t('cli.list.enrolled') : t('cli.list.pending')} ·{' '}
                  {d.hasKey ? t('cli.list.withKey') : t('cli.list.passphrase')} ·{' '}
                  {d.lastSeenAt
                    ? t('cli.list.lastSeen', { date: f.dateTime(d.lastSeenAt) })
                    : t('cli.list.never')}
                </span>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void guarded(() => api.del(`/cli/devices/${d.id}`))}
              >
                {t('cli.list.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
