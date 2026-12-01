import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { THREAT_PROFILES, type ThreatProfile } from '@hirz/shared';
import { api } from '../../lib/api.ts';
import { keys, useMe } from '../../lib/queries.ts';
import { ErrorMessage } from '../../components/ErrorMessage.tsx';
import { CustomProfile } from './CustomProfile.tsx';

/** Threat profile choice (PLAN §2.5): changes applicable checklist items and pillar weights. */
export function ProfilePicker() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe();
  const [error, setError] = useState<unknown>(null);
  const current = me.data?.user.threatProfile;
  const choose = async (threatProfile: ThreatProfile) => {
    setError(null);
    try {
      qc.setQueryData(keys.me, await api.patch('/me', { threatProfile }));
      await Promise.all(
        [keys.checklist, keys.score, keys.findings, keys.week, keys.profile].map((k) =>
          qc.invalidateQueries({ queryKey: k }),
        ),
      );
    } catch (e) {
      setError(e);
    }
  };
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{t('profiles.legend')}</legend>
      <div className="grid gap-2 md:grid-cols-3">
        {THREAT_PROFILES.map((p) => (
          <label
            key={p}
            className="flex cursor-pointer gap-3 rounded-xl border border-border p-3 has-[:checked]:border-brand-600 has-[:checked]:bg-brand-50 dark:has-[:checked]:bg-brand-800/30"
          >
            <input
              type="radio"
              name="threat-profile"
              className="mt-1 size-4 accent-brand-700"
              checked={current === p}
              onChange={() => void choose(p)}
            />
            <span>
              <span className="block font-medium">{t(`profiles.${p}.name`)}</span>
              <span className="block text-xs text-fg-muted">{t(`profiles.${p}.who`)}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="text-xs text-fg-muted">{t('profiles.help')}</p>
      <ErrorMessage error={error} />
      <CustomProfile />
    </fieldset>
  );
}
