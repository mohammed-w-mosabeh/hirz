import { count, eq } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';
import type { User } from '@hirz/shared';

export type UserRow = typeof sqliteSchema.users.$inferSelect;
export type NewUser = typeof sqliteSchema.users.$inferInsert;

export class UsersRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t.users;
  }
  async count(): Promise<number> {
    const [r] = await this.h.db.select({ n: count() }).from(this.t);
    return Number(r?.n ?? 0);
  }
  async byId(id: string): Promise<UserRow | undefined> {
    const [u] = await this.h.db.select().from(this.t).where(eq(this.t.id, id)).limit(1);
    return u;
  }
  async byHandle(handle: string): Promise<UserRow | undefined> {
    const [u] = await this.h.db.select().from(this.t).where(eq(this.t.handle, handle)).limit(1);
    return u;
  }
  async firstAdmin(): Promise<UserRow | undefined> {
    const [u] = await this.h.db.select().from(this.t).where(eq(this.t.role, 'admin')).limit(1);
    return u;
  }
  async insert(u: NewUser): Promise<void> {
    await this.h.db.insert(this.t).values(u);
  }
  async update(id: string, patch: Partial<NewUser>): Promise<void> {
    await this.h.db.update(this.t).set(patch).where(eq(this.t.id, id));
  }
  async adminIds(): Promise<string[]> {
    return (await this.h.db.select({ id: this.t.id }).from(this.t).where(eq(this.t.role, 'admin'))).map(
      (r) => r.id,
    );
  }
  async adminCount(): Promise<number> {
    const rows = await this.h.db.select({ id: this.t.id }).from(this.t).where(eq(this.t.role, 'admin'));
    return rows.length;
  }
  async delete(id: string): Promise<void> {
    await this.h.db.delete(this.t).where(eq(this.t.id, id));
  }
}

export function toApiUser(u: UserRow): User {
  return {
    id: u.id,
    handle: u.handle,
    displayName: u.displayName,
    role: u.role,
    locale: u.locale as User['locale'],
    timezone: u.timezone,
    theme: u.theme as User['theme'],
    numerals: u.numerals as User['numerals'],
    threatProfile: u.threatProfile as User['threatProfile'],
    csMode: u.csMode,
    createdAt: u.createdAt,
  };
}
