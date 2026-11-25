import { createHash } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { randomToken, type HirzDb, type sqliteSchema } from '@hirz/db';

export type SessionRow = typeof sqliteSchema.sessions.$inferSelect;

export const hashSessionId = (id: string): string => createHash('sha256').update(id).digest('hex');

/** Opaque session IDs; only their SHA-256 is stored (ADR 0002). */
export class SessionsRepo {
  private readonly h: HirzDb;
  private readonly idleMs: number;
  private readonly absoluteMs: number;
  constructor(h: HirzDb, opts: { idleSeconds: number; absoluteSeconds: number }) {
    this.h = h;
    this.idleMs = opts.idleSeconds * 1000;
    this.absoluteMs = opts.absoluteSeconds * 1000;
  }
  private get t() {
    return this.h.t.sessions;
  }

  async create(
    userId: string,
    meta: { ipHash?: string; userAgent?: string; reauth?: boolean },
  ): Promise<{ id: string; row: SessionRow }> {
    const id = randomToken(32);
    const now = Date.now();
    const row: SessionRow = {
      idHash: hashSessionId(id),
      userId,
      csrfToken: randomToken(32),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + this.absoluteMs,
      reauthAt: meta.reauth ? now : null,
      ipHash: meta.ipHash ?? null,
      userAgent: meta.userAgent?.slice(0, 256) ?? null,
    };
    await this.h.db.insert(this.t).values(row);
    return { id, row };
  }

  /** Returns the session if valid; expired sessions are deleted. Touches last_seen at most once a minute. */
  async resolve(id: string): Promise<SessionRow | undefined> {
    const idHash = hashSessionId(id);
    const [s] = await this.h.db.select().from(this.t).where(eq(this.t.idHash, idHash)).limit(1);
    if (!s) return undefined;
    const now = Date.now();
    if (s.expiresAt <= now || s.lastSeenAt + this.idleMs <= now) {
      await this.h.db.delete(this.t).where(eq(this.t.idHash, idHash));
      return undefined;
    }
    if (now - s.lastSeenAt > 60_000) {
      await this.h.db.update(this.t).set({ lastSeenAt: now }).where(eq(this.t.idHash, idHash));
      s.lastSeenAt = now;
    }
    return s;
  }

  /** Rotate: issue a new ID for the same user, delete the old one (login, re-auth, privilege change). */
  async rotate(
    old: SessionRow,
    meta: { ipHash?: string; userAgent?: string; reauth?: boolean },
  ): Promise<{ id: string; row: SessionRow }> {
    await this.h.db.delete(this.t).where(eq(this.t.idHash, old.idHash));
    const next = await this.create(old.userId, meta);
    if (!meta.reauth && old.reauthAt) {
      await this.h.db
        .update(this.t)
        .set({ reauthAt: old.reauthAt })
        .where(eq(this.t.idHash, next.row.idHash));
      next.row.reauthAt = old.reauthAt;
    }
    return next;
  }

  async destroy(idHash: string): Promise<void> {
    await this.h.db.delete(this.t).where(eq(this.t.idHash, idHash));
  }

  async destroyAllForUser(userId: string): Promise<void> {
    await this.h.db.delete(this.t).where(eq(this.t.userId, userId));
  }

  async purgeExpired(): Promise<void> {
    await this.h.db.delete(this.t).where(and(lt(this.t.expiresAt, Date.now())));
  }
}
