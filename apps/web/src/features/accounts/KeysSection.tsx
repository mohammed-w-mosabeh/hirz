import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Smartphone, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  KEY_KINDS,
  TIERS,
  type Account,
  type KeyKind,
  type SecurityKey,
  type SecurityKeyList,
} from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { keys as qk } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardDescription, CardTitle } from '../../components/ui/card.tsx';
import { Field } from '../../components/ui/field.tsx';
import { Input } from '../../components/ui/input.tsx';
import { Select } from '../../components/ui/select.tsx';
import { TierBadge } from './TierBadge.tsx';

/** Product names, not translated. Suggestions only: any model can be typed. */
const MODELS: Record<KeyKind, string[]> = {
  hardware: [
    'YubiKey 5 NFC',
    'YubiKey 5C NFC',
    'YubiKey Bio',
    'Security Key NFC',
    'Google Titan',
    'Nitrokey 3',
    'SoloKey',
  ],
  passkey_provider: [
    'iCloud Keychain',
    'Google Password Manager',
    'Windows Hello',
    'Bitwarden',
    '1Password',
    'Proton Pass',
    'Dashlane',
    'KeePassXC',
  ],
};

/** Security keys and passkey providers (PLAN §2.3, ADR 0022). */
export function KeysSection({
  accounts,
  onChanged,
}: {
  accounts: Account[];
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({
    queryKey: qk.securityKeys,
    queryFn: () => api.get<SecurityKeyList>('/security-keys'),
  });
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await Promise.all([qc.invalidateQueries({ queryKey: qk.securityKeys }), onChanged()]);
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  const list = q.data?.keys ?? [];
  const sorted = [...accounts].sort(
    (a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || a.label.localeCompare(b.label),
  );

  return (
    <Card className="space-y-4" aria-labelledby="keys-heading">
      <div>
        <CardTitle id="keys-heading">{t('accounts.keys.title')}</CardTitle>
        <CardDescription>{t('accounts.keys.intro')}</CardDescription>
      </div>
      <ErrorMessage error={error ?? q.error} />
      {q.data && list.length === 0 && <p className="text-sm text-fg-muted">{t('accounts.keys.empty')}</p>}
      <ul className="space-y-3">
        {list.map((k) => (
          <KeyRow
            key={k.id}
            k={k}
            accounts={sorted}
            onSave={(ids) => run(() => api.put(`/security-keys/${k.id}/accounts`, { accountIds: ids }))}
            onDelete={() => run(() => api.del(`/security-keys/${k.id}`))}
          />
        ))}
      </ul>
      <AddKey onAdd={(body) => run(() => api.post('/security-keys', body))} />
    </Card>
  );
}

function KeyRow({
  k,
  accounts,
  onSave,
  onDelete,
}: {
  k: SecurityKey;
  accounts: Account[];
  onSave: (ids: string[]) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<Set<string>>(new Set(k.accountIds));
  const names = accounts.filter((a) => k.accountIds.includes(a.id)).map((a) => a.label);
  const Icon = k.kind === 'hardware' ? KeyRound : Smartphone;
  return (
    <li className="space-y-2 rounded-xl border border-border p-3" data-testid="security-key">
      <div className="flex flex-wrap items-center gap-2">
        <Icon aria-hidden className="size-4 text-brand-700 dark:text-brand-500" />
        <span className="font-medium">{k.label}</span>
        <span className="text-sm text-fg-muted">
          {t(`accounts.keys.kind.${k.kind}`)}
          {k.model && <span dir="ltr">{` · ${k.model}`}</span>}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="ms-auto"
          onClick={() => void onDelete()}
          aria-label={t('accounts.keys.delete', { name: k.label })}
        >
          <Trash2 aria-hidden className="size-4" />
        </Button>
      </div>
      {k.location && <p className="text-sm">{t('accounts.keys.keptAt', { location: k.location })}</p>}
      <p className="text-sm text-fg-muted">
        {names.length ? (
          <>
            {t('accounts.keys.enrolledOn', { count: names.length })} <span dir="ltr">{names.join(', ')}</span>
          </>
        ) : (
          t('accounts.keys.notEnrolled')
        )}
      </p>
      {accounts.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">
            {t('accounts.keys.choose', { name: k.label })}
          </summary>
          <fieldset className="mt-2 max-h-64 space-y-1 overflow-y-auto">
            <legend className="sr-only">{t('accounts.keys.choose', { name: k.label })}</legend>
            {accounts.map((a) => (
              <label key={a.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-brand-700"
                  checked={picked.has(a.id)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(a.id);
                    else next.delete(a.id);
                    setPicked(next);
                  }}
                />
                <span dir="ltr">{a.label}</span>
                <TierBadge tier={a.tier} />
              </label>
            ))}
          </fieldset>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => void onSave([...picked])}>
            {t('common.save')}
          </Button>
        </details>
      )}
    </li>
  );
}

function AddKey({
  onAdd,
}: {
  onAdd: (b: { kind: KeyKind; label: string; model?: string; location?: string }) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<KeyKind>('hardware');
  const [label, setLabel] = useState('');
  const [model, setModel] = useState('');
  const [location, setLocation] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await onAdd({
      kind,
      label,
      ...(model.trim() ? { model } : {}),
      ...(location.trim() ? { location } : {}),
    });
    if (ok) {
      setLabel('');
      setModel('');
      setLocation('');
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3 border-t border-border pt-4">
      <h3 className="font-medium">{t('accounts.keys.addTitle')}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('accounts.keys.kindLabel')}>
          <Select value={kind} onChange={(e) => setKind(e.target.value as KeyKind)}>
            {KEY_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`accounts.keys.kind.${k}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('accounts.keys.label')} help={t('accounts.keys.labelHelp')}>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} required />
        </Field>
        <Field label={t('accounts.keys.model')}>
          <Input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            maxLength={80}
            list={`key-models-${kind}`}
            dir="ltr"
          />
        </Field>
        <datalist id={`key-models-${kind}`}>
          {MODELS[kind].map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <Field label={t('accounts.keys.location')} help={t('accounts.keys.locationHelp')}>
          <Input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={120} />
        </Field>
      </div>
      <Button type="submit" size="sm">
        {t('accounts.keys.add')}
      </Button>
    </form>
  );
}
