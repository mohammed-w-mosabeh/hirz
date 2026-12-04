import { Link, Outlet, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  Boxes,
  Briefcase,
  Building2,
  Database,
  HeartPulse,
  HeartHandshake,
  EyeOff,
  Fingerprint,
  Gauge,
  Globe,
  KeyRound,
  Link2,
  Route,
  Award,
  LaptopMinimal,
  ListChecks,
  ListTodo,
  LogOut,
  Network,
  ScrollText,
  ShieldAlert,
  Settings,
  Terminal,
  UserRound,
  Users,
  FileText,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, setCsrfToken } from '../lib/api.ts';
import { changeLocale } from '../lib/i18n.ts';
import { applyTheme } from '../lib/theme.ts';
import { keys, useMe, useStatus } from '../lib/queries.ts';
import { AssistBanner } from '../features/family/assist.tsx';
import { BrandMark } from './BrandMark.tsx';
import { PreferencesBar } from './PreferencesBar.tsx';
import { Alert } from './ui/alert.tsx';
import { Button } from './ui/button.tsx';

interface NavItem {
  to?: string;
  label: string;
  icon: LucideIcon;
  admin?: boolean;
}

const NAV: NavItem[] = [
  { to: '/', label: 'nav.dashboard', icon: Gauge },
  { to: '/findings', label: 'nav.findings', icon: ShieldAlert },
  { to: '/passwords', label: 'nav.passwords', icon: KeyRound },
  { to: '/identities', label: 'nav.identities', icon: Fingerprint },
  { to: '/accounts', label: 'nav.accounts', icon: UserRound },
  { to: '/connected-apps', label: 'nav.connectedApps', icon: Link2 },
  { to: '/brokers', label: 'nav.brokers', icon: Building2 },
  { to: '/checklist', label: 'nav.checklist', icon: ListChecks },
  { to: '/programs', label: 'nav.programs', icon: Route },
  { to: '/achievements', label: 'nav.achievements', icon: Award },
  { to: '/network', label: 'nav.network', icon: Network },
  { to: '/domains', label: 'nav.domains', icon: Globe },
  { to: '/devices', label: 'nav.devices', icon: LaptopMinimal },
  { to: '/family', label: 'nav.family', icon: Users },
  { to: '/reports', label: 'nav.reports', icon: FileText },
  { to: '/legacy', label: 'nav.legacy', icon: HeartHandshake },
  { to: '/settings', label: 'nav.settings', icon: Settings },
  { to: '/settings/notifications', label: 'nav.notifications', icon: Bell },
  { to: '/settings/privacy', label: 'nav.privacy', icon: EyeOff },
  { to: '/settings/data', label: 'nav.data', icon: Database },
  { to: '/settings/cli', label: 'nav.cli', icon: Terminal },
  { to: '/admin/audit', label: 'nav.audit', icon: ScrollText, admin: true },
  { to: '/admin/jobs', label: 'nav.jobs', icon: ListTodo, admin: true },
  { to: '/admin/hibp-domains', label: 'nav.domainBreaches', icon: Globe, admin: true },
  { to: '/admin/services', label: 'nav.services', icon: Boxes, admin: true },
  { to: '/admin/self-audit', label: 'nav.selfAudit', icon: HeartPulse, admin: true },
  { to: '/admin/workspaces', label: 'nav.workspaces', icon: Briefcase, admin: true },
];

export function AppShell() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  // The signed-in profile's preferences win over the device's pre-login choices.
  const user = me.data?.user;
  const demoMode = useStatus().data?.demoMode ?? false;
  useEffect(() => {
    // Demo profiles are read-only, so the device's own choices win there.
    if (!user || demoMode) return;
    if (user.locale !== i18n.language) void changeLocale(user.locale);
    applyTheme(user.theme);
  }, [user, i18n, demoMode]);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  const isAdmin = me.data?.user.role === 'admin';

  const signOut = async () => {
    await api.post('/auth/logout').catch(() => {});
    setCsrfToken(undefined);
    qc.setQueryData(keys.me, null);
    await navigate({ to: '/login' });
  };

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[16rem_1fr] print:block">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-surface focus:p-2"
      >
        {t('common.skipToContent')}
      </a>
      <aside className="border-b border-border bg-surface lg:min-h-dvh lg:border-b-0 lg:border-e print:hidden">
        <div className="flex items-center justify-between p-4">
          <BrandMark />
        </div>
        <nav aria-label={t('nav.main')} className="overflow-x-auto px-2 pb-2 lg:pb-4">
          <ul className="flex gap-1 lg:flex-col">
            {NAV.filter((n) => !n.admin || isAdmin).map((n) => (
              <li key={n.label} className="shrink-0">
                {n.to ? (
                  <Link
                    to={n.to}
                    activeOptions={{ exact: n.to === '/' || n.to === '/settings' }}
                    className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-fg-muted hover:bg-surface-muted data-[status=active]:bg-brand-50 data-[status=active]:font-medium data-[status=active]:text-brand-800 dark:data-[status=active]:bg-brand-800/30 dark:data-[status=active]:text-brand-100"
                  >
                    <n.icon aria-hidden className="size-4" />
                    {t(n.label)}
                  </Link>
                ) : (
                  <span
                    aria-disabled="true"
                    className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-fg-muted/60"
                  >
                    <n.icon aria-hidden className="size-4" />
                    {t(n.label)}
                    <span className="ms-auto rounded-full bg-surface-muted px-2 text-[10px] uppercase tracking-wide">
                      {t('nav.comingSoon')}
                    </span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </nav>
      </aside>
      <div className="min-w-0">
        <header className="flex items-center justify-end gap-2 border-b border-border bg-surface/60 px-4 py-2 backdrop-blur print:hidden">
          <span className="me-auto text-sm text-fg-muted">{me.data?.user.displayName}</span>
          <PreferencesBar signedIn />
          <Button variant="ghost" size="sm" onClick={signOut}>
            <LogOut aria-hidden className="rtl-flip size-4" />
            {t('common.signOut')}
          </Button>
        </header>
        {demoMode && (
          <div className="p-4 pb-0">
            <Alert tone="info">{t('demo.banner')}</Alert>
          </div>
        )}
        {!online && (
          <div className="p-4 pb-0">
            <Alert tone="warn">{t('common.offline')}</Alert>
          </div>
        )}
        {!demoMode && <AssistBanner />}
        <main id="main" className="mx-auto max-w-5xl p-4 lg:p-8 print:max-w-none print:p-0">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
