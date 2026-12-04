import { QueryClient, useQuery } from '@tanstack/react-query';
import type { BrandingState, HouseholdState, MeResponse, ProviderList, SetupStatus } from '@hirz/shared';
import { api, ApiError, setCsrfToken } from './api.ts';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, err) => !(err instanceof ApiError && err.status > 0 && err.status < 500) && count < 2,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});

export const keys = {
  status: ['setup-status'] as const,
  me: ['me'] as const,
  audit: ['audit'] as const,
  providers: ['providers'] as const,
  identities: ['identities'] as const,
  breaches: ['breaches'] as const,
  jobs: ['jobs'] as const,
  csWraps: ['cs-wraps'] as const,
  vault: ['vault'] as const,
  imports: ['imports'] as const,
  accounts: ['accounts'] as const,
  spof: ['sms-spof'] as const,
  securityKeys: ['security-keys'] as const,
  drills: ['drills'] as const,
  infostealer: ['infostealer-hits'] as const,
  hibpDomains: ['hibp-domains'] as const,
  networks: ['networks'] as const,
  domains: ['domains'] as const,
  devices: ['devices'] as const,
  services: ['services'] as const,
  connectedApps: ['connected-apps'] as const,
  brokers: ['brokers'] as const,
  brokerRequests: ['broker-requests'] as const,
  programs: ['programs'] as const,
  achievements: ['achievements'] as const,
  profile: ['profile'] as const,
  oidc: ['oidc'] as const,
  legacy: ['legacy'] as const,
  apiTokens: ['api-tokens'] as const,
  assist: ['assist'] as const,
  findings: ['findings'] as const,
  checklist: ['checklist'] as const,
  score: ['score'] as const,
  week: ['week'] as const,
  activity: ['activity'] as const,
  history: ['score-history'] as const,
  household: ['household'] as const,
  branding: ['branding'] as const,
  msp: ['msp'] as const,
  workspaces: ['workspaces'] as const,
};

export async function fetchStatus(): Promise<SetupStatus> {
  return api.get<SetupStatus>('/setup/status');
}

/** Current session, or null when signed out. */
export async function fetchMe(): Promise<MeResponse | null> {
  try {
    const me = await api.get<MeResponse>('/me');
    setCsrfToken(me.csrfToken);
    return me;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      setCsrfToken(undefined);
      return null;
    }
    throw e;
  }
}

export const statusQuery = { queryKey: keys.status, queryFn: fetchStatus };
export const meQuery = { queryKey: keys.me, queryFn: fetchMe };
export const useStatus = () => useQuery(statusQuery);
export const useMe = () => useQuery(meQuery);
export const brandingQuery = {
  queryKey: keys.branding,
  queryFn: () => api.get<BrandingState>('/branding'),
  staleTime: 5 * 60_000,
};
export const providersQuery = {
  queryKey: keys.providers,
  queryFn: () => api.get<ProviderList>('/providers'),
};
export const householdQuery = {
  queryKey: keys.household,
  queryFn: () => api.get<HouseholdState>('/household'),
};
