import { readFileSync } from 'node:fs';
import { and, eq } from 'drizzle-orm';
import * as client from 'openid-client';
import type { HirzDb } from '@hirz/db';
import { HirzError, type HirzConfig } from '@hirz/shared';
import type { OidcFetch } from '../egress/oidc.ts';

export const OIDC_CALLBACK_PATH = '/api/v1/auth/oidc/callback';

/** What travels in the single-use challenge row between /login (or /link) and /callback. */
export interface OidcFlow {
  mode: 'login' | 'link';
  state: string;
  nonce: string;
  verifier: string;
}

/**
 * OIDC sign-in (PLAN §5, ADR 0038): authorization code + PKCE + state + nonce, ID token validated by
 * openid-client. An OIDC subject only ever signs in to the Hirz user who linked it while signed in.
 */
export class OidcService {
  private readonly d: {
    h: HirzDb;
    config?: HirzConfig['oidc'];
    publicUrl: string;
    demoMode: boolean;
    fetch?: OidcFetch;
  };
  private discovered?: Promise<client.Configuration>;
  constructor(deps: OidcService['d']) {
    this.d = deps;
  }

  get enabled(): boolean {
    return !!this.d.config && !!this.d.fetch && !this.d.demoMode;
  }
  get name(): string {
    return this.d.config?.name ?? 'SSO';
  }
  get redirectUri(): string {
    return this.d.publicUrl + OIDC_CALLBACK_PATH;
  }

  private secret(): string {
    const c = this.d.config!;
    return c.clientSecretFile ? readFileSync(c.clientSecretFile, 'utf8').trim() : c.clientSecret!;
  }

  /** Discovery, cached once it succeeds; a failure is retried on the next attempt. */
  private configuration(): Promise<client.Configuration> {
    if (!this.enabled) return Promise.reject(new HirzError('not_found'));
    this.discovered ??= (async () => {
      const c = this.d.config!;
      const fetch = this.d.fetch!;
      const issuer = new URL(c.issuer);
      const auth =
        c.tokenAuth === 'client_secret_post'
          ? client.ClientSecretPost(this.secret())
          : client.ClientSecretBasic(this.secret());
      const cfg = await client.discovery(
        issuer,
        c.clientId,
        { redirect_uris: [this.redirectUri], response_types: ['code'] },
        auth,
        {
          [client.customFetch]: fetch as unknown as client.CustomFetch,
          execute: issuer.protocol === 'http:' ? [client.allowInsecureRequests] : [],
        },
      );
      const m = cfg.serverMetadata();
      for (const u of [m.token_endpoint, m.jwks_uri]) if (u) fetch.allow(u);
      cfg[client.customFetch] = fetch as unknown as client.CustomFetch;
      return cfg;
    })();
    this.discovered.catch(() => (this.discovered = undefined));
    return this.discovered;
  }

  /** Build the authorization URL and the values the callback must see again. */
  async start(mode: OidcFlow['mode']): Promise<{ url: string; flow: OidcFlow }> {
    const cfg = await this.configuration();
    const flow: OidcFlow = {
      mode,
      state: client.randomState(),
      nonce: client.randomNonce(),
      verifier: client.randomPKCECodeVerifier(),
    };
    const url = client.buildAuthorizationUrl(cfg, {
      redirect_uri: this.redirectUri,
      scope: 'openid',
      response_type: 'code',
      code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
      code_challenge_method: 'S256',
      state: flow.state,
      nonce: flow.nonce,
      // Linking asks the provider to confirm who is at the keyboard, not reuse a stale provider session.
      ...(mode === 'link' ? { prompt: 'login', max_age: '0' } : {}),
    });
    return { url: url.href, flow };
  }

  /** Exchange the code and validate the ID token; returns the verified issuer and subject. */
  async finish(search: string, flow: OidcFlow): Promise<{ issuer: string; subject: string }> {
    const cfg = await this.configuration();
    const current = new URL(this.redirectUri);
    current.search = search;
    const tokens = await client.authorizationCodeGrant(cfg, current, {
      pkceCodeVerifier: flow.verifier,
      expectedState: flow.state,
      expectedNonce: flow.nonce,
      idTokenExpected: true,
      ...(flow.mode === 'link' ? { maxAge: 0 } : {}),
    });
    const claims = tokens.claims();
    if (!claims?.sub || !claims.iss) throw new HirzError('invalid_credentials');
    return { issuer: claims.iss, subject: claims.sub };
  }

  private get t() {
    return this.d.h.t.oidcIdentities;
  }

  async userFor(issuer: string, subject: string): Promise<string | undefined> {
    const [row] = await this.d.h.db
      .select({ userId: this.t.userId })
      .from(this.t)
      .where(and(eq(this.t.issuer, issuer), eq(this.t.subject, subject)));
    return row?.userId;
  }

  async touch(issuer: string, subject: string, now = Date.now()): Promise<void> {
    await this.d.h.db
      .update(this.t)
      .set({ lastUsedAt: now })
      .where(and(eq(this.t.issuer, issuer), eq(this.t.subject, subject)));
  }

  /** Link (or re-link) the user's identity at this issuer. Refuses a subject linked to someone else. */
  async link(userId: string, issuer: string, subject: string, now = Date.now()): Promise<void> {
    const owner = await this.userFor(issuer, subject);
    if (owner && owner !== userId) throw new HirzError('conflict', 'linked to another user');
    await this.d.h.db.delete(this.t).where(and(eq(this.t.userId, userId), eq(this.t.issuer, issuer)));
    await this.d.h.db.insert(this.t).values({ issuer, subject, userId, createdAt: now, lastUsedAt: null });
  }

  async unlink(userId: string): Promise<boolean> {
    const rows = await this.d.h.db.delete(this.t).where(eq(this.t.userId, userId)).returning();
    return rows.length > 0;
  }

  /** The user's links for the data export: who they are at which provider, never tokens. */
  async export(userId: string) {
    return this.d.h.db
      .select({
        issuer: this.t.issuer,
        subject: this.t.subject,
        createdAt: this.t.createdAt,
        lastUsedAt: this.t.lastUsedAt,
      })
      .from(this.t)
      .where(eq(this.t.userId, userId));
  }

  async linked(userId: string): Promise<{ createdAt: number; lastUsedAt: number | null } | null> {
    const [row] = await this.d.h.db
      .select({ createdAt: this.t.createdAt, lastUsedAt: this.t.lastUsedAt })
      .from(this.t)
      .where(eq(this.t.userId, userId));
    return row ?? null;
  }
}
