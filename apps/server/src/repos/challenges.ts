import { eq, lt } from 'drizzle-orm';
import { newId, type HirzDb } from '@hirz/db';

export type ChallengeKind = 'register' | 'login' | 'reauth' | 'oidc';
const TTL_MS = 5 * 60_000;

/** Single-use WebAuthn challenges with a 5-minute TTL (ADR 0002). */
export class ChallengesRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  async create(kind: ChallengeKind, challenge: string, userId?: string): Promise<string> {
    const t = this.h.t.authChallenges;
    await this.h.db.delete(t).where(lt(t.expiresAt, Date.now()));
    const id = newId('chl');
    await this.h.db
      .insert(t)
      .values({ id, kind, challenge, userId: userId ?? null, expiresAt: Date.now() + TTL_MS });
    return id;
  }
  /** Consume (delete) and return the challenge if it exists, matches kind, and hasn't expired. */
  async consume(
    id: string,
    kind: ChallengeKind,
  ): Promise<{ challenge: string; userId: string | null } | undefined> {
    const t = this.h.t.authChallenges;
    const [row] = await this.h.db.delete(t).where(eq(t.id, id)).returning();
    if (!row || row.kind !== kind || row.expiresAt <= Date.now()) return undefined;
    return { challenge: row.challenge, userId: row.userId };
  }
}
