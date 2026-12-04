import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { isPluginProviderId, type PluginInfo, type ProviderStatus } from '@hirz/shared';
import { providersQuery } from './queries.ts';

type Field = 'name' | 'purpose' | 'sends';

/**
 * A provider's display strings. Built-ins come from the catalog; a plugin (ADR 0044) brings its own, in
 * English and optionally Arabic, so they are shown as written (plain text, never HTML).
 */
export function useProviderText() {
  const { t, i18n } = useTranslation();
  const list = useQuery(providersQuery);
  const pick = (info: PluginInfo, field: Field) => {
    const s = info[field];
    return i18n.language.startsWith('ar') && s.ar ? s.ar : s.en;
  };
  return (p: string | Pick<ProviderStatus, 'id' | 'plugin'>, field: Field = 'name'): string => {
    const id = typeof p === 'string' ? p : p.id;
    const info =
      typeof p === 'string' ? list.data?.providers.find((x) => x.id === id)?.plugin : (p.plugin ?? null);
    if (info) return pick(info, field);
    // A plugin that is no longer installed: its id is all we have.
    if (isPluginProviderId(id)) return id.slice('plugin:'.length);
    return t(`providers.${id}.${field}`);
  };
}
