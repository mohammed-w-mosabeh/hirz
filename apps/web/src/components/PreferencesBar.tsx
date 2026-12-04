import { Languages, Moon, Sun, SunMoon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { LOCALES, type Theme } from '@hirz/shared';
import { changeLocale } from '../lib/i18n.ts';
import { applyTheme, storedTheme } from '../lib/theme.ts';
import { api } from '../lib/api.ts';
import { queryClient, keys, useStatus } from '../lib/queries.ts';
import { Button } from './ui/button.tsx';

const nextTheme: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const themeIcon = { system: SunMoon, light: Sun, dark: Moon };

/** Language + theme toggles; persisted locally and, when signed in (and not in read-only demo mode), on the profile. */
export function PreferencesBar({ signedIn }: { signedIn: boolean }) {
  const { t, i18n } = useTranslation();
  const [theme, setTheme] = useState<Theme>(storedTheme());
  // The next language in the list (with two, a toggle); the full list is in Settings.
  const at = LOCALES.findIndex((l) => l.code === i18n.language);
  const next = LOCALES[(at + 1) % LOCALES.length]!;
  const other = next.code;
  const ThemeIcon = themeIcon[theme];
  const demoMode = useStatus().data?.demoMode ?? false;
  const persist = async (patch: Record<string, string>) => {
    if (!signedIn || demoMode) return;
    await api.patch('/me', patch).catch(() => {});
    await queryClient.invalidateQueries({ queryKey: keys.me });
  };
  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="sm"
        lang={other}
        aria-label={t('common.language')}
        onClick={async () => {
          await changeLocale(other);
          await persist({ locale: other });
        }}
      >
        <Languages aria-hidden className="size-4" />
        {next.nativeName}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        aria-label={`${t('common.theme')}: ${t(`common.theme${theme[0]!.toUpperCase()}${theme.slice(1)}`)}`}
        onClick={async () => {
          const n = nextTheme[theme];
          setTheme(n);
          applyTheme(n);
          await persist({ theme: n });
        }}
      >
        <ThemeIcon aria-hidden className="size-4" />
      </Button>
    </div>
  );
}
