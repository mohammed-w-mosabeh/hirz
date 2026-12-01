import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { HirzDb } from '@hirz/db';
import type { PlatformFact } from '@hirz/findings';
import {
  APP_REVIEW_DAYS,
  HirzError,
  PLATFORM_DEFS,
  PLATFORMS,
  type AppReviewBody,
  type ConnectedApps,
  type GithubCheck,
  type GithubKey,
  type Platform,
  type Tier,
} from '@hirz/shared';
import { EgressError, type Egress } from '../egress/egress.ts';
import type { ProvidersRepo } from '../repos/providers.ts';

const DAY = 86_400_000;
const GH = 'https://api.github.com';
const TIER_RANK: Record<Tier, number> = { critical: 3, high: 2, normal: 1 };

export interface AccountLite {
  domain: string;
  status: string;
  tier: Tier;
}

const onPlatform = (p: Platform, domain: string) =>
  PLATFORM_DEFS[p].domains.some((d) => domain === d || domain.endsWith(`.${d}`));

/** Connected-apps reviews and the one-shot GitHub key check (PLAN §2.9, ADR 0032). */
export class ConnectedAppsService {
  private readonly d: {
    h: HirzDb;
    egress: Egress;
    providers: ProvidersRepo;
    accounts: (userId: string) => Promise<AccountLite[]>;
  };
  constructor(deps: ConnectedAppsService['d']) {
    this.d = deps;
  }

  private get t() {
    return this.d.h.t.appReviews;
  }

  private async reviews(userId: string) {
    const rows = await this.d.h.db.select().from(this.t).where(eq(this.t.userId, userId));
    return new Map(rows.map((r) => [r.platform as Platform, r]));
  }

  async list(userId: string, now = Date.now()): Promise<ConnectedApps> {
    const accounts = (await this.d.accounts(userId)).filter((a) => a.status === 'active');
    const reviews = await this.reviews(userId);
    return {
      platforms: PLATFORMS.map((platform) => {
        const r = reviews.get(platform);
        const hasAccount = accounts.some((a) => onPlatform(platform, a.domain));
        return {
          platform,
          hasAccount,
          reviewedAt: r?.reviewedAt ?? null,
          due: hasAccount && (!r || now - r.reviewedAt > APP_REVIEW_DAYS * DAY),
          removed: r?.removed ?? null,
          kept: r?.kept ?? null,
        };
      }),
      githubCheck: (await this.d.providers.get('github_api'))?.enabled ?? false,
    };
  }

  async review(userId: string, platform: Platform, b: AppReviewBody, now = Date.now()): Promise<void> {
    const row = { reviewedAt: now, removed: b.removed ?? null, kept: b.kept ?? null };
    await this.d.h.db
      .insert(this.t)
      .values({ userId, platform, ...row })
      .onConflictDoUpdate({ target: [this.t.userId, this.t.platform], set: row });
  }

  async export(userId: string) {
    const rows = await this.d.h.db.select().from(this.t).where(eq(this.t.userId, userId));
    return rows.map(({ userId: _u, ...r }) => r);
  }

  async purge(userId: string): Promise<void> {
    await this.d.h.db.delete(this.t).where(eq(this.t.userId, userId));
  }

  async remove(userId: string, platform: Platform): Promise<void> {
    await this.d.h.db.delete(this.t).where(and(eq(this.t.userId, userId), eq(this.t.platform, platform)));
  }

  /** Platforms the user has an account on, with the highest account tier there. */
  async facts(userId: string): Promise<PlatformFact[]> {
    const accounts = (await this.d.accounts(userId)).filter((a) => a.status === 'active');
    const reviews = await this.reviews(userId);
    const out: PlatformFact[] = [];
    for (const platform of PLATFORMS) {
      const on = accounts.filter((a) => onPlatform(platform, a.domain));
      if (!on.length) continue;
      const tier = on.reduce<Tier>((t, a) => (TIER_RANK[a.tier] > TIER_RANK[t] ? a.tier : t), 'normal');
      out.push({
        platform,
        name: PLATFORM_DEFS[platform].name,
        tier,
        reviewedAt: reviews.get(platform)?.reviewedAt ?? null,
      });
    }
    return out;
  }

  /**
   * Lists the keys that can act as the user on GitHub. The token is only used for these requests: it is
   * not stored, logged or returned. Key material isn't returned either, only titles and fingerprints.
   */
  async githubCheck(token: string): Promise<GithubCheck> {
    const get = async <T>(path: string) => {
      try {
        return await this.d.egress.json<T>('github_api', `${GH}${path}`, {
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
          },
          timeoutMs: 15_000,
        });
      } catch (e) {
        if (e instanceof EgressError && e.code === 'provider_disabled')
          throw new HirzError('provider_disabled');
        throw new HirzError('upstream_failed');
      }
    };
    const user = await get<{ login?: unknown }>('/user');
    if (user.status === 401 || user.status === 403) throw new HirzError('validation', 'token refused');
    if (user.status !== 200 || typeof user.data?.login !== 'string') throw new HirzError('upstream_failed');
    const keys: GithubKey[] = [];
    const notAllowed: GithubCheck['notAllowed'] = [];
    const lists = [
      ['ssh', '/user/keys?per_page=100'],
      ['signing', '/user/ssh_signing_keys?per_page=100'],
      ['gpg', '/user/gpg_keys?per_page=100'],
    ] as const;
    for (const [kind, path] of lists) {
      const r = await get<Record<string, unknown>[]>(path);
      if (r.status !== 200 || !Array.isArray(r.data)) {
        notAllowed.push(kind);
        continue;
      }
      for (const k of r.data.slice(0, 100)) keys.push(parseKey(kind, k));
    }
    return { login: user.data.login.slice(0, 100), keys, notAllowed };
  }
}

const time = (v: unknown) => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

function parseKey(kind: GithubKey['kind'], k: Record<string, unknown>): GithubKey {
  const title = typeof k.title === 'string' ? k.title : typeof k.name === 'string' ? k.name : '';
  return {
    kind,
    title: title.slice(0, 200),
    fingerprint:
      kind === 'gpg' ? (typeof k.key_id === 'string' ? k.key_id.slice(0, 40) : null) : sshFingerprint(k.key),
    createdAt: time(k.created_at),
    lastUsedAt: time(k.last_used),
  };
}

/** "ssh-ed25519 AAAA… comment" → "SHA256:…" (as `ssh-keygen -lf` prints it). */
export function sshFingerprint(key: unknown): string | null {
  if (typeof key !== 'string') return null;
  const blob = key.trim().split(/\s+/)[1];
  if (!blob || !/^[A-Za-z0-9+/]+=*$/.test(blob)) return null;
  const digest = createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64');
  return `SHA256:${digest.replace(/=+$/, '')}`;
}
