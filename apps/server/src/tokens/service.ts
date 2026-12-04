import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { newId, type HirzDb, type sqliteSchema } from '@hirz/db';
import { API_TOKEN_MAX, API_TOKEN_PREFIX, HirzError, type ApiToken, type ApiTokenScope } from '@hirz/shared';
import { sha256Hex } from '../repos/cli-devices.ts';
import type { Policy } from '../plugins/auth.ts';

const DAY = 86_400_000;
const USED_EVERY_MS = 60_000;
const TOKEN_RE = new RegExp(`^Bearer (${API_TOKEN_PREFIX}[A-Za-z0-9_-]{43})$`);

/** Key material, account deletion paths and the legacy contacts never take a token (ADR 0040). */
const DENIED = [
  /^\/api\/v1\/me(\/|$)/,
  /^\/api\/v1\/auth\//,
  /^\/api\/v1\/cli\//,
  /^\/api\/v1\/legacy(\/|$)/,
  /^\/api\/v1\/household\/me\/box-key$/,
  /^\/api\/v1\/household\/assist(\/|$)/,
  /^\/api\/v1\/household\/assist(\/|$)/,
  /^\/api\/v1\/household\/members\/:id\/hrk$/,
];

/** Whether a personal API token may call this route at all, and which scope it needs (ADR 0040). */
export function tokenAllows(route: {
  method: string;
  url: string;
  policy: Policy;
  reauth: boolean;
}): ApiTokenScope | null {
  if (route.policy !== 'user' || route.reauth) return null;
  if (DENIED.some((re) => re.test(route.url))) return null;
  // The read-only MCP endpoint is a POST that only reads (ADR 0042).
  if (route.url === '/api/v1/mcp') return route.method === 'POST' ? 'read' : null;
  return route.method === 'GET' || route.method === 'HEAD' ? 'read' : 'write';
}

type Row = typeof sqliteSchema.apiTokens.$inferSelect;

const toApi = (r: Row): ApiToken => ({
  id: r.id,
  name: r.name,
  scopes: r.scopes as ApiTokenScope[],
  createdAt: r.createdAt,
  lastUsedAt: r.lastUsedAt,
  expiresAt: r.expiresAt!,
});

/** Personal API tokens: created by a browser session, shown once, stored as a SHA-256 hash. */
export class ApiTokenService {
  private readonly h: HirzDb;
  private readonly audit: (action: string, actor: string, target: string) => Promise<void>;
  constructor(h: HirzDb, audit: (action: string, actor: string, target: string) => Promise<void>) {
    this.h = h;
    this.audit = audit;
  }
  private get t() {
    return this.h.t.apiTokens;
  }

  async list(userId: string): Promise<ApiToken[]> {
    const rows = await this.h.db
      .select()
      .from(this.t)
      .where(eq(this.t.userId, userId))
      .orderBy(this.t.createdAt);
    return rows.map(toApi);
  }

  async create(
    userId: string,
    input: { name: string; scopes: ApiTokenScope[]; expiresInDays: number },
    now = Date.now(),
  ): Promise<{ token: string; apiToken: ApiToken }> {
    if ((await this.list(userId)).length >= API_TOKEN_MAX) throw new HirzError('conflict', 'too many tokens');
    const token = API_TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const row: Row = {
      id: newId('pat'),
      userId,
      name: input.name.trim(),
      scopes: [...input.scopes].sort(),
      tokenHash: sha256Hex(token),
      lastUsedAt: null,
      expiresAt: now + input.expiresInDays * DAY,
      createdAt: now,
    };
    await this.h.db.insert(this.t).values(row);
    await this.audit('token.created', userId, row.id);
    return { token, apiToken: toApi(row) };
  }

  async revoke(userId: string, id: string): Promise<void> {
    const res = await this.h.db
      .delete(this.t)
      .where(and(eq(this.t.userId, userId), eq(this.t.id, id)))
      .returning({ id: this.t.id });
    if (res.length === 0) throw new HirzError('not_found');
    await this.audit('token.revoked', userId, id);
  }

  /** Resolve `Bearer hirz_pat_…` to its row, or null (unknown, malformed or expired). */
  async resolve(
    header: string,
    now = Date.now(),
  ): Promise<{ id: string; userId: string; scopes: ApiTokenScope[] } | null> {
    const m = TOKEN_RE.exec(header);
    if (!m) return null;
    const [row] = await this.h.db
      .select()
      .from(this.t)
      .where(eq(this.t.tokenHash, sha256Hex(m[1]!)));
    if (!row || (row.expiresAt ?? 0) <= now) return null;
    if (!row.lastUsedAt || now - row.lastUsedAt > USED_EVERY_MS)
      await this.h.db.update(this.t).set({ lastUsedAt: now }).where(eq(this.t.id, row.id));
    return { id: row.id, userId: row.userId, scopes: row.scopes as ApiTokenScope[] };
  }
}
