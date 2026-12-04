import { randomBytes } from 'node:crypto';
import { newId } from '@hirz/db';
import {
  HirzError,
  INVITE_TTL_MS,
  MSP_LOGO_MAX_BYTES,
  severityBand,
  type Branding,
  type FindingKind,
  type MspSettings,
  type Workspace,
  type WorkspaceOverview,
} from '@hirz/shared';
import type { CredentialsRepo } from '../repos/credentials.ts';
import type { FindingsRepo } from '../repos/findings.ts';
import { tokenHash, type HouseholdRow, type HouseholdsRepo, type InviteRow } from '../repos/households.ts';
import type { MetaRepo } from '../repos/meta.ts';
import type { UserRow, UsersRepo } from '../repos/users.ts';
import type { FindingsService } from '../findings/service.ts';
import { HouseholdService } from '../households/service.ts';

export const META_MSP = 'msp.settings';
export const META_MSP_LOGO = 'msp.logo';
const COUNTED = new Set(['open', 'snoozed']);
const DAY = 86_400_000;
const TREND_DAYS = 90;
const TOP_KINDS = 5;

export interface MspDeps {
  meta: MetaRepo;
  households: HouseholdsRepo;
  users: UsersRepo;
  credentials: CredentialsRepo;
  findings: FindingsService;
  findingsRepo: FindingsRepo;
}

interface Stored {
  enabled: boolean;
  name: string;
  contact: string | null;
  accent: string | null;
}
const DEFAULTS: Stored = { enabled: false, name: '', contact: null, accent: null };

/** Checks the magic bytes: the declared type must match the file (ADR 0046: PNG or JPEG, never SVG). */
export function logoType(bytes: Buffer): 'image/png' | 'image/jpeg' | null {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}

/** Pro / MSP mode (ADR 0046): instance branding, client workspaces (households) and consented overviews. */
export class MspService {
  private readonly d: MspDeps;
  constructor(deps: MspDeps) {
    this.d = deps;
  }

  private async stored(): Promise<Stored> {
    const raw = await this.d.meta.get(META_MSP);
    if (!raw) return DEFAULTS;
    try {
      return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Stored>) };
    } catch {
      return DEFAULTS;
    }
  }

  async settings(): Promise<MspSettings> {
    const s = await this.stored();
    return {
      enabled: s.enabled,
      branding: {
        name: s.name,
        contact: s.contact,
        accent: s.accent,
        logo: (await this.d.meta.get(META_MSP_LOGO)) || null,
      },
    };
  }

  /** The branding every signed-in user sees; null while MSP mode is off. */
  async branding(): Promise<Branding | null> {
    const s = await this.settings();
    return s.enabled ? s.branding : null;
  }

  async enabled(): Promise<boolean> {
    return (await this.stored()).enabled;
  }

  async update(patch: Partial<Stored>): Promise<MspSettings> {
    const next = { ...(await this.stored()) };
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (next as Record<string, unknown>)[k] = v;
    if (next.enabled && !next.name)
      throw new HirzError('validation', 'a provider name is required', [
        { path: 'name', message: 'required' },
      ]);
    await this.d.meta.set(META_MSP, JSON.stringify(next));
    return this.settings();
  }

  async setLogo(type: 'image/png' | 'image/jpeg', base64: string): Promise<MspSettings> {
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length === 0 || bytes.length > MSP_LOGO_MAX_BYTES)
      throw new HirzError('validation', 'logo too large', [{ path: 'data', message: 'too_large' }]);
    if (logoType(bytes) !== type)
      throw new HirzError('validation', 'not a PNG or JPEG file', [{ path: 'data', message: 'type' }]);
    // Re-encoded from the bytes, so the stored data URL is canonical.
    await this.d.meta.set(META_MSP_LOGO, `data:${type};base64,${bytes.toString('base64')}`);
    return this.settings();
  }

  async clearLogo(): Promise<MspSettings> {
    await this.d.meta.set(META_MSP_LOGO, '');
    return this.settings();
  }

  async requireEnabled(): Promise<void> {
    if (!(await this.enabled())) throw new HirzError('not_found');
  }

  // ---- Workspaces ----

  async workspace(hh: HouseholdRow, now = Date.now()): Promise<Workspace> {
    const members = await this.d.households.members(hh.id);
    let active = 0;
    for (const m of members) if (await this.d.credentials.hasUsableCredential(m.userId)) active++;
    const invite = members.some((m) => m.role === 'admin')
      ? null
      : ((await this.d.households.pendingInvites(hh.id, now)).find((i) => i.role === 'admin') ?? null);
    return {
      id: hh.id,
      name: hh.name,
      createdAt: hh.createdAt,
      members: members.length,
      activeMembers: active,
      hasAdmin: members.some((m) => m.role === 'admin'),
      adminInvite: invite && HouseholdService.toInvite(invite),
      sharedAt: hh.mspSharedAt ?? null,
    };
  }

  async list(now = Date.now()): Promise<Workspace[]> {
    const all = await this.d.households.all();
    const out = await Promise.all(all.map((hh) => this.workspace(hh, now)));
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async byId(id: string): Promise<HouseholdRow> {
    const hh = await this.d.households.byId(id);
    if (!hh) throw new HirzError('not_found');
    return hh;
  }

  /** A household the operator doesn't join, with a first-admin invite. */
  async create(operator: UserRow, name: string, hint: string | undefined, now = Date.now()) {
    const row: HouseholdRow = {
      id: newId('hh'),
      name,
      hrkRotationRecommended: false,
      createdBy: operator.id,
      createdAt: now,
      mspSharedAt: null,
      mspSharedBy: null,
    };
    await this.d.households.insert(row);
    return { row, ...(await this.invite(operator, row, hint, now)) };
  }

  /**
   * A new first-admin invite. Only while no admin has joined (ADR 0046): afterwards the client's admins
   * decide who joins. Replaces any earlier pending invite from the operator.
   */
  async invite(operator: UserRow, hh: HouseholdRow, hint: string | undefined, now = Date.now()) {
    const members = await this.d.households.members(hh.id);
    if (members.some((m) => m.role === 'admin'))
      throw new HirzError('conflict', 'the workspace already has an admin');
    for (const inv of await this.d.households.pendingInvites(hh.id, now))
      await this.d.households.deleteInvite(inv.id);
    const token = randomBytes(32).toString('base64url');
    const inv: InviteRow = {
      id: newId('inv'),
      householdId: hh.id,
      tokenHash: tokenHash(token),
      role: 'admin',
      nameHint: hint ?? null,
      emailEnc: null,
      createdBy: operator.id,
      expiresAt: now + INVITE_TTL_MS,
      acceptedAt: null,
      acceptedBy: null,
      createdAt: now,
    };
    await this.d.households.insertInvite(inv);
    return { invite: inv, token };
  }

  /** Only empty workspaces; one with members is the client's to delete. */
  async remove(hh: HouseholdRow): Promise<void> {
    if ((await this.d.households.members(hh.id)).length > 0)
      throw new HirzError('conflict', 'the workspace has members');
    await this.d.households.delete(hh.id);
  }

  /** The consented aggregate (ADR 0046): no names, per-member scores or details. */
  async overview(hh: HouseholdRow, now = Date.now()): Promise<WorkspaceOverview> {
    if (!hh.mspSharedAt) throw new HirzError('forbidden', 'the workspace does not share its overview');
    const scores: (number | null)[] = [];
    const severity = { critical: 0, high: 0, medium: 0, low: 0 };
    const kinds = new Map<FindingKind, number>();
    for (const m of await this.d.households.members(hh.id)) {
      const user = await this.d.users.byId(m.userId);
      if (!user) continue;
      const ev = await this.d.findings.evaluate(user, now);
      const total = this.d.findings.score(ev).total;
      scores.push(total === null ? null : Math.round(total * 10) / 10);
      for (const r of ev.rows) {
        if (!COUNTED.has(r.status)) continue;
        severity[severityBand(r.severity / 1000)]++;
        kinds.set(r.kind as FindingKind, (kinds.get(r.kind as FindingKind) ?? 0) + 1);
      }
    }
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const snaps = await this.d.findingsRepo.snapshots(
      hh.id,
      day(now - TREND_DAYS * DAY),
      day(now + DAY),
      'household',
    );
    return {
      score: HouseholdService.aggregate(scores),
      trend: snaps.map((s) => ({ date: s.date, total: s.total === null ? null : s.total / 100 })),
      severity,
      topKinds: [...kinds.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, TOP_KINDS)
        .map(([kind, count]) => ({ kind, count })),
    };
  }
}
