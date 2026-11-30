import { and, asc, eq, inArray, isNotNull, or } from 'drizzle-orm';
import type { HirzDb, sqliteSchema } from '@hirz/db';

export type NetworkRow = typeof sqliteSchema.networks.$inferSelect;
export type AgentRow = typeof sqliteSchema.agents.$inferSelect;
export type NetDeviceRow = typeof sqliteSchema.netDevices.$inferSelect;

export const deviceAad = (id: string, column: 'mac_enc' | 'hostname_enc') => ({
  table: 'net_devices',
  column,
  rowId: id,
});

/** Networks, agents and devices (ADR 0024). Callers check access. */
export class NetworkRepo {
  private readonly h: HirzDb;
  constructor(h: HirzDb) {
    this.h = h;
  }
  private get t() {
    return this.h.t;
  }

  // ---- Networks ----

  /** Networks owned by this user or by this household. */
  async visible(userId: string, householdId: string | null): Promise<NetworkRow[]> {
    const n = this.t.networks;
    const mine = and(eq(n.ownerType, 'user'), eq(n.ownerId, userId));
    const where = householdId
      ? or(mine, and(eq(n.ownerType, 'household'), eq(n.ownerId, householdId)))
      : mine;
    return this.h.db.select().from(n).where(where).orderBy(asc(n.createdAt));
  }

  async network(id: string): Promise<NetworkRow | undefined> {
    const [row] = await this.h.db.select().from(this.t.networks).where(eq(this.t.networks.id, id)).limit(1);
    return row;
  }

  async insertNetwork(row: NetworkRow): Promise<void> {
    await this.h.db.insert(this.t.networks).values(row);
  }

  async updateNetwork(id: string, patch: Partial<Omit<NetworkRow, 'id'>>): Promise<void> {
    await this.h.db.update(this.t.networks).set(patch).where(eq(this.t.networks.id, id));
  }

  async deleteNetwork(id: string): Promise<void> {
    await this.h.db.delete(this.t.networks).where(eq(this.t.networks.id, id));
  }

  /** A user's own networks (purged with their data). */
  async deleteOwnedBy(userId: string): Promise<void> {
    const n = this.t.networks;
    await this.h.db.delete(n).where(and(eq(n.ownerType, 'user'), eq(n.ownerId, userId)));
  }

  // ---- Agents ----

  async agentsFor(networkIds: string[]): Promise<AgentRow[]> {
    if (networkIds.length === 0) return [];
    const a = this.t.agents;
    return this.h.db.select().from(a).where(inArray(a.networkId, networkIds)).orderBy(asc(a.createdAt));
  }

  async agent(id: string): Promise<AgentRow | undefined> {
    const [row] = await this.h.db.select().from(this.t.agents).where(eq(this.t.agents.id, id)).limit(1);
    return row;
  }

  async agentByEnrollHash(hash: string): Promise<AgentRow | undefined> {
    const a = this.t.agents;
    const [row] = await this.h.db.select().from(a).where(eq(a.enrollHash, hash)).limit(1);
    return row;
  }

  async agentByTokenHash(hash: string): Promise<AgentRow | undefined> {
    const a = this.t.agents;
    const [row] = await this.h.db.select().from(a).where(eq(a.tokenHash, hash)).limit(1);
    return row;
  }

  async insertAgent(row: AgentRow): Promise<void> {
    await this.h.db.insert(this.t.agents).values(row);
  }

  async updateAgent(id: string, patch: Partial<Omit<AgentRow, 'id' | 'networkId'>>): Promise<void> {
    await this.h.db.update(this.t.agents).set(patch).where(eq(this.t.agents.id, id));
  }

  async deleteAgent(id: string): Promise<void> {
    await this.h.db.delete(this.t.agents).where(eq(this.t.agents.id, id));
  }

  /** Enrolled agents (for the offline job). */
  async enrolledAgents(): Promise<AgentRow[]> {
    const a = this.t.agents;
    return this.h.db.select().from(a).where(isNotNull(a.tokenHash));
  }

  // ---- Devices ----

  async devices(networkIds: string[]): Promise<NetDeviceRow[]> {
    if (networkIds.length === 0) return [];
    const d = this.t.netDevices;
    return this.h.db.select().from(d).where(inArray(d.networkId, networkIds)).orderBy(asc(d.ip));
  }

  async device(id: string): Promise<NetDeviceRow | undefined> {
    const [row] = await this.h.db
      .select()
      .from(this.t.netDevices)
      .where(eq(this.t.netDevices.id, id))
      .limit(1);
    return row;
  }

  async insertDevices(rows: NetDeviceRow[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 200)
      await this.h.db.insert(this.t.netDevices).values(rows.slice(i, i + 200));
  }

  async updateDevice(id: string, patch: Partial<Omit<NetDeviceRow, 'id' | 'networkId'>>): Promise<void> {
    await this.h.db.update(this.t.netDevices).set(patch).where(eq(this.t.netDevices.id, id));
  }
}
