import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Download, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError, request } from '../../lib/api.ts';
import { keys, useMe } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Alert } from '../../components/ui/alert.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { ReauthPanel } from './ReauthPanel.tsx';

type Pending = { kind: 'export' } | { kind: 'delete-data' } | { kind: 'delete-account' };

/** Your data: export and delete-everything (PLAN §2.12, ADR 0017). */
export function DataPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useMe();
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<string | null>(null);
  const [reauthFor, setReauthFor] = useState<Pending | null>(null);
  const [confirm, setConfirm] = useState({ data: '', account: '' });
  if (!me.data) return null;
  const { user, security } = me.data;

  const exportNow = async () => {
    const data = await api.get<{ exportedAt: string }>('/me/export');
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `hirz-export-${data.exportedAt.slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setDone(t('data.exported'));
  };
  const run = async (p: Pending) => {
    setError(null);
    setDone(null);
    try {
      if (p.kind === 'export') await exportNow();
      if (p.kind === 'delete-data') {
        await api.post('/me/delete-data', { confirm: confirm.data });
        await qc.invalidateQueries();
        setConfirm({ ...confirm, data: '' });
        setDone(t('data.deletedData'));
      }
      if (p.kind === 'delete-account') {
        await request('DELETE', '/me', { confirm: confirm.account });
        qc.setQueryData(keys.me, null);
        await navigate({ to: '/login' });
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reauth_required') setReauthFor(p);
      else setError(e);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('data.title')}</h1>
        <p className="mt-1 text-fg-muted">{t('data.intro')}</p>
      </div>
      {done && <Alert tone="ok">{done}</Alert>}
      <ErrorMessage error={error} />
      {reauthFor && (
        <ReauthPanel
          hasPasskey={security.passkeys.length > 0}
          hasPassword={security.totpEnabled}
          onDone={() => {
            const p = reauthFor;
            setReauthFor(null);
            void run(p);
          }}
        />
      )}

      <Card className="space-y-3">
        <CardTitle>{t('data.exportTitle')}</CardTitle>
        <CardDescription>{t('data.exportBody')}</CardDescription>
        <Button onClick={() => void run({ kind: 'export' })}>
          <Download aria-hidden className="size-4" />
          {t('data.exportButton')}
        </Button>
      </Card>

      <Card className="space-y-3 border-danger/40">
        <CardTitle>{t('data.deleteDataTitle')}</CardTitle>
        <CardDescription>{t('data.deleteDataBody')}</CardDescription>
        <div className="max-w-sm">
          <Field label={t('data.typeHandle', { handle: user.handle })}>
            <Input
              dir="ltr"
              value={confirm.data}
              onChange={(e) => setConfirm({ ...confirm, data: e.target.value })}
            />
          </Field>
        </div>
        <Button
          variant="danger"
          disabled={confirm.data !== user.handle}
          onClick={() => void run({ kind: 'delete-data' })}
        >
          <Trash2 aria-hidden className="size-4" />
          {t('data.deleteDataButton')}
        </Button>
      </Card>

      <Card className="space-y-3 border-danger/40">
        <CardTitle>{t('data.deleteAccountTitle')}</CardTitle>
        <CardDescription>
          {t(user.role === 'admin' ? 'data.deleteAccountAdmin' : 'data.deleteAccountBody')}
        </CardDescription>
        <div className="max-w-sm">
          <Field label={t('data.typeHandle', { handle: user.handle })}>
            <Input
              dir="ltr"
              value={confirm.account}
              onChange={(e) => setConfirm({ ...confirm, account: e.target.value })}
            />
          </Field>
        </div>
        <Button
          variant="danger"
          disabled={confirm.account !== user.handle}
          onClick={() => void run({ kind: 'delete-account' })}
        >
          <Trash2 aria-hidden className="size-4" />
          {t('data.deleteAccountButton')}
        </Button>
      </Card>
    </div>
  );
}
