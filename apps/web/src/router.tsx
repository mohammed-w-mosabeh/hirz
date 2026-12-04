import { createRootRoute, createRoute, createRouter, Outlet, redirect } from '@tanstack/react-router';
import { AppShell } from './components/AppShell.tsx';
import { AccountsPage } from './features/accounts/AccountsPage.tsx';
import { FindingsPage } from './features/findings/FindingsPage.tsx';
import { ChecklistPage } from './features/checklist/ChecklistPage.tsx';
import { NotificationsPage } from './features/settings/NotificationsPage.tsx';
import { DataPage } from './features/settings/DataPage.tsx';
import { CliPage } from './features/settings/CliPage.tsx';
import { SelfAuditPage } from './features/admin/SelfAuditPage.tsx';
import { WorkspacesPage } from './features/msp/WorkspacesPage.tsx';
import { AuditPage } from './features/admin/AuditPage.tsx';
import { JobsPage } from './features/admin/JobsPage.tsx';
import { HibpDomainsPage } from './features/admin/HibpDomainsPage.tsx';
import { NetworkPage } from './features/network/NetworkPage.tsx';
import { DomainsPage } from './features/domains/DomainsPage.tsx';
import { DevicesPage } from './features/devices/DevicesPage.tsx';
import { ServicesPage } from './features/services/ServicesPage.tsx';
import { ConnectedAppsPage } from './features/connected/ConnectedAppsPage.tsx';
import { BrokersPage } from './features/brokers/BrokersPage.tsx';
import { ProgramsPage } from './features/programs/ProgramsPage.tsx';
import { AchievementsPage } from './features/achievements/AchievementsPage.tsx';
import { LegacyPage } from './features/legacy/LegacyPage.tsx';
import { ReportsPage } from './features/reports/ReportsPage.tsx';
import { IdentitiesPage } from './features/identities/IdentitiesPage.tsx';
import { PasswordsPage } from './features/passwords/PasswordsPage.tsx';
import { LoginPage } from './features/auth/LoginPage.tsx';
import { DashboardPage } from './features/dashboard/DashboardPage.tsx';
import { PrivacyPage } from './features/settings/PrivacyPage.tsx';
import { SettingsPage } from './features/settings/SettingsPage.tsx';
import { SetupWizard } from './features/setup/SetupWizard.tsx';
import { FamilyPage } from './features/family/FamilyPage.tsx';
import { JoinPage } from './features/family/JoinPage.tsx';
import { meQuery, queryClient, statusQuery } from './lib/queries.ts';

const rootRoute = createRootRoute({ component: Outlet });

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  beforeLoad: async () => {
    const status = await queryClient.ensureQueryData(statusQuery);
    if (status.setupComplete) throw redirect({ to: '/' });
  },
  component: SetupWizard,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: async () => {
    const status = await queryClient.ensureQueryData(statusQuery);
    if (!status.setupComplete) throw redirect({ to: '/setup' });
    if (await queryClient.fetchQuery(meQuery)) throw redirect({ to: '/' });
  },
  component: LoginPage,
});

const joinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/join/$token',
  beforeLoad: async () => {
    const status = await queryClient.ensureQueryData(statusQuery);
    if (!status.setupComplete) throw redirect({ to: '/setup' });
  },
  component: JoinPage,
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async () => {
    const status = await queryClient.ensureQueryData(statusQuery);
    if (!status.setupComplete) throw redirect({ to: '/setup' });
    const me = await queryClient.ensureQueryData(meQuery);
    if (!me) throw redirect({ to: '/login' });
    return { me };
  },
  component: AppShell,
});

const dashboardRoute = createRoute({ getParentRoute: () => appRoute, path: '/', component: DashboardPage });
const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings',
  component: SettingsPage,
});
const privacyRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings/privacy',
  component: PrivacyPage,
});
const adminOnly = ({ context }: { context: unknown }) => {
  if ((context as { me: { user: { role: string } } }).me.user.role !== 'admin') throw redirect({ to: '/' });
};
const auditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/admin/audit',
  beforeLoad: adminOnly,
  component: AuditPage,
});
const jobsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/admin/jobs',
  beforeLoad: adminOnly,
  component: JobsPage,
});
const passwordsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/passwords',
  component: PasswordsPage,
});
const identitiesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/identities',
  component: IdentitiesPage,
});

const accountsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/accounts',
  component: AccountsPage,
});

const findingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/findings',
  component: FindingsPage,
});

const checklistRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/checklist',
  component: ChecklistPage,
});

const notificationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings/notifications',
  component: NotificationsPage,
});

const dataRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings/data',
  component: DataPage,
});
const cliRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings/cli',
  component: CliPage,
});
const networkRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/network',
  component: NetworkPage,
});
const domainsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/domains',
  component: DomainsPage,
});
const devicesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/devices',
  component: DevicesPage,
});
const reportsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/reports',
  component: ReportsPage,
});
const familyRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/family',
  component: FamilyPage,
});
const programsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/programs',
  component: ProgramsPage,
});
const achievementsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/achievements',
  component: AchievementsPage,
});
const legacyRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/legacy',
  component: LegacyPage,
});
const brokersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/brokers',
  component: BrokersPage,
});
const connectedAppsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/connected-apps',
  component: ConnectedAppsPage,
});
const servicesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/admin/services',
  component: ServicesPage,
});
const hibpDomainsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/admin/hibp-domains',
  beforeLoad: adminOnly,
  component: HibpDomainsPage,
});
const selfAuditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/admin/self-audit',
  beforeLoad: adminOnly,
  component: SelfAuditPage,
});
const workspacesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/admin/workspaces',
  beforeLoad: adminOnly,
  component: WorkspacesPage,
});

const routeTree = rootRoute.addChildren([
  setupRoute,
  loginRoute,
  joinRoute,
  appRoute.addChildren([
    dashboardRoute,
    passwordsRoute,
    identitiesRoute,
    accountsRoute,
    findingsRoute,
    checklistRoute,
    familyRoute,
    cliRoute,
    notificationsRoute,
    dataRoute,
    selfAuditRoute,
    workspacesRoute,
    settingsRoute,
    privacyRoute,
    auditRoute,
    jobsRoute,
    hibpDomainsRoute,
    servicesRoute,
    connectedAppsRoute,
    brokersRoute,
    programsRoute,
    achievementsRoute,
    legacyRoute,
    networkRoute,
    domainsRoute,
    devicesRoute,
    reportsRoute,
  ]),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
