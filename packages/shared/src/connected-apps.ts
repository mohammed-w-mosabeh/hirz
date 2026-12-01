import { z } from 'zod';

/** Guided review of apps connected to big sign-in platforms (PLAN §2.9, ADR 0032). */

export const PLATFORMS = ['google', 'microsoft', 'github', 'meta', 'apple', 'x'] as const;
export type Platform = (typeof PLATFORMS)[number];

export interface PlatformDef {
  /** Brand name, not translated. */
  name: string;
  /** Account domains that mean "you have an account here". */
  domains: readonly string[];
  /** Where to review access: `connectedApps.links.<key>` labels the link. */
  links: readonly { key: string; url: string }[];
}

export const PLATFORM_DEFS: Record<Platform, PlatformDef> = {
  google: {
    name: 'Google',
    domains: ['google.com', 'gmail.com', 'youtube.com'],
    links: [
      { key: 'thirdParty', url: 'https://myaccount.google.com/connections' },
      { key: 'devices', url: 'https://myaccount.google.com/device-activity' },
    ],
  },
  microsoft: {
    name: 'Microsoft',
    domains: ['microsoft.com', 'live.com', 'outlook.com', 'hotmail.com', 'xbox.com', 'skype.com'],
    links: [
      { key: 'thirdParty', url: 'https://account.live.com/consent/Manage' },
      { key: 'work', url: 'https://myapps.microsoft.com/' },
    ],
  },
  github: {
    name: 'GitHub',
    domains: ['github.com'],
    links: [
      { key: 'oauthApps', url: 'https://github.com/settings/applications' },
      { key: 'githubApps', url: 'https://github.com/settings/installations' },
      { key: 'keys', url: 'https://github.com/settings/keys' },
      { key: 'tokens', url: 'https://github.com/settings/tokens' },
    ],
  },
  meta: {
    name: 'Meta',
    domains: ['facebook.com', 'instagram.com', 'meta.com', 'messenger.com'],
    links: [
      { key: 'facebookApps', url: 'https://www.facebook.com/settings/?tab=applications' },
      { key: 'instagramApps', url: 'https://www.instagram.com/accounts/manage_access/' },
    ],
  },
  apple: {
    name: 'Apple',
    domains: ['apple.com', 'icloud.com'],
    links: [{ key: 'signInWithApple', url: 'https://account.apple.com/account/manage' }],
  },
  x: {
    name: 'X',
    domains: ['x.com', 'twitter.com'],
    links: [{ key: 'thirdParty', url: 'https://x.com/settings/connected_apps' }],
  },
};

/** A review is due again after this long (ADR 0032). */
export const APP_REVIEW_DAYS = 180;

export const appReviewBodySchema = z
  .object({
    /** Apps or keys the user removed in this review, and how many they kept (optional, for their record). */
    removed: z.number().int().min(0).max(1000).optional(),
    kept: z.number().int().min(0).max(1000).optional(),
  })
  .strict();
export type AppReviewBody = z.infer<typeof appReviewBodySchema>;

export const platformStatusSchema = z.object({
  platform: z.enum(PLATFORMS),
  /** An active account on one of the platform's domains is in the inventory. */
  hasAccount: z.boolean(),
  reviewedAt: z.number().nullable(),
  due: z.boolean(),
  removed: z.number().nullable(),
  kept: z.number().nullable(),
});
export type PlatformStatus = z.infer<typeof platformStatusSchema>;
export const connectedAppsSchema = z.object({
  platforms: z.array(platformStatusSchema),
  /** The github_api provider is on (needed for the GitHub key check). */
  githubCheck: z.boolean(),
});
export type ConnectedApps = z.infer<typeof connectedAppsSchema>;

// ---- GitHub one-shot check: the token is used for these requests and then dropped ----

export const GITHUB_TOKEN_RE = /^(gh[pousr]_[A-Za-z0-9]{36,251}|github_pat_[A-Za-z0-9_]{22,255})$/;
export const githubCheckBodySchema = z.object({ token: z.string().regex(GITHUB_TOKEN_RE) }).strict();

export const githubKeySchema = z.object({
  kind: z.enum(['ssh', 'signing', 'gpg']),
  title: z.string(),
  /** "SHA256:…" for SSH keys (matches `ssh-keygen -lf`), the key id for GPG. */
  fingerprint: z.string().nullable(),
  createdAt: z.number().nullable(),
  lastUsedAt: z.number().nullable(),
});
export type GithubKey = z.infer<typeof githubKeySchema>;
export const githubCheckSchema = z.object({
  login: z.string(),
  keys: z.array(githubKeySchema),
  /** Lists the token wasn't allowed to read (missing scope / permission). */
  notAllowed: z.array(z.enum(['ssh', 'signing', 'gpg'])),
});
export type GithubCheck = z.infer<typeof githubCheckSchema>;
