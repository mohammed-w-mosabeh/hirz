import type { DeviceFact } from '@hirz/findings';
import { randomBytes } from 'node:crypto';
import { toBase64Url } from '@hirz/crypto';
import {
  AGENT_CHECKS,
  CHECKIN_CODE_TTL_MS,
  CHECKIN_KINDS,
  DEVICE_CHECKS,
  POSTURE_TOKEN_RE,
  checksFor,
  DEVICE_REVIEW_DAYS,
  HirzError,
  MAX_DEVICES,
  type Device,
  type DeviceCreate,
  type DeviceList,
  type DeviceCheck,
  type PostureReport,
  type DeviceEdit,
} from '@hirz/shared';
import { newId } from '@hirz/db';
import type { EndpointRow, EndpointsRepo } from '../repos/endpoints.ts';
import { sha256Hex } from '../repos/cli-devices.ts';

const DAY = 86_400_000;
const SEEN_EVERY_MS = 60_000;
const token = (prefix: string) => `${prefix}${toBase64Url(randomBytes(32))}`;

/** Devices with guided checks (PLAN §2.8, ADR 0030). */
export class DeviceService {
  private readonly repo: EndpointsRepo;
  constructor(repo: EndpointsRepo) {
    this.repo = repo;
  }

  async list(userId: string, now = Date.now()): Promise<DeviceList> {
    return { devices: (await this.repo.forUser(userId)).map((r) => present(r, now)) };
  }

  async require(userId: string, id: string): Promise<EndpointRow> {
    const row = await this.repo.ownedBy(userId, id);
    if (!row) throw new HirzError('not_found');
    return row;
  }

  async create(userId: string, b: DeviceCreate, now = Date.now()): Promise<EndpointRow> {
    if ((await this.repo.forUser(userId)).length >= MAX_DEVICES) throw new HirzError('conflict');
    const row: EndpointRow = {
      id: newId('dev'),
      userId,
      agentId: null,
      source: 'manual',
      name: b.name,
      kind: b.kind,
      os: b.os,
      osVersion: b.osVersion ?? null,
      posture: {},
      reviewedAt: null,
      lastSeen: null,
      createdAt: now,
      updatedAt: now,
      enrollHash: null,
      enrollExpiresAt: null,
      tokenHash: null,
      agentVersion: null,
      agentChecks: null,
      pendingUpdates: null,
    };
    await this.repo.insert(row);
    return row;
  }

  async update(row: EndpointRow, b: DeviceEdit, now = Date.now()): Promise<void> {
    const applicable = new Set(checksFor(row.kind));
    const posture = { ...row.posture };
    // Only checks that apply to this kind of device are stored.
    for (const [k, v] of Object.entries(b.posture ?? {}))
      if (applicable.has(k as never) && v) posture[k as keyof typeof posture] = v;
    await this.repo.update(row.id, {
      ...(b.name !== undefined ? { name: b.name } : {}),
      ...(b.os !== undefined ? { os: b.os } : {}),
      ...(b.osVersion !== undefined ? { osVersion: b.osVersion } : {}),
      posture,
      ...(b.reviewed ? { reviewedAt: now } : {}),
      updatedAt: now,
    });
  }

  remove(row: EndpointRow): Promise<void> {
    return this.repo.delete(row.id);
  }

  // ---- Agent check-in (ADR 0030 amendment 30b) ----

  /** One-time code for `hirz-agent posture enroll`; replaces any unused code. Computers only. */
  async checkinCode(row: EndpointRow, now = Date.now()): Promise<{ code: string; expiresAt: number }> {
    if (!CHECKIN_KINDS.includes(row.kind)) throw new HirzError('validation');
    const code = token('hirz_pst_enroll_');
    const expiresAt = now + CHECKIN_CODE_TTL_MS;
    await this.repo.update(row.id, { enrollHash: sha256Hex(code), enrollExpiresAt: expiresAt });
    return { code, expiresAt };
  }

  /** Stop accepting check-ins from this device's agent (and drop an unused code). */
  async revokeCheckin(row: EndpointRow, now = Date.now()): Promise<void> {
    await this.repo.update(row.id, {
      tokenHash: null,
      enrollHash: null,
      enrollExpiresAt: null,
      agentChecks: null,
      source: 'manual',
      updatedAt: now,
    });
  }

  /** Code → token. A new enrolment replaces the previous agent's token. */
  async enroll(
    code: string,
    version: string,
    now = Date.now(),
  ): Promise<{ deviceId: string; token: string }> {
    const row = await this.repo.byEnrollHash(sha256Hex(code));
    if (!row || (row.enrollExpiresAt ?? 0) < now) throw new HirzError('unauthenticated');
    const t = token('hirz_pst_');
    await this.repo.update(row.id, {
      tokenHash: sha256Hex(t),
      enrollHash: null,
      enrollExpiresAt: null,
      agentVersion: version,
      lastSeen: now,
    });
    return { deviceId: row.id, token: t };
  }

  /** `Bearer hirz_pst_…` → device id. */
  async auth(header: string, now = Date.now()): Promise<string | null> {
    const m = /^Bearer (\S+)$/.exec(header);
    if (!m || !POSTURE_TOKEN_RE.test(m[1]!)) return null;
    const row = await this.repo.byTokenHash(sha256Hex(m[1]!));
    if (!row) return null;
    if (!row.lastSeen || now - row.lastSeen > SEEN_EVERY_MS)
      await this.repo.update(row.id, { lastSeen: now });
    return row.id;
  }

  /**
   * A check-in: yes/no answers for the checks the agent can read replace the stored ones; "unknown"
   * keeps the user's answer. The kind and name stay the user's.
   */
  async report(deviceId: string, r: PostureReport, now = Date.now()): Promise<void> {
    const row = await this.repo.get(deviceId);
    if (!row) throw new HirzError('unauthenticated');
    const applicable = new Set<DeviceCheck>(checksFor(row.kind));
    const posture = { ...row.posture };
    const answered: DeviceCheck[] = [];
    for (const c of AGENT_CHECKS) {
      const v = r.checks[c];
      if (!applicable.has(c) || (v !== 'yes' && v !== 'no')) continue;
      posture[c] = v;
      answered.push(c);
    }
    await this.repo.update(row.id, {
      source: 'agent',
      os: r.os,
      osVersion: r.osVersion,
      agentVersion: r.version,
      posture,
      agentChecks: answered,
      pendingUpdates: r.pendingUpdates,
      lastSeen: now,
      updatedAt: now,
    });
  }

  async facts(userId: string): Promise<DeviceFact[]> {
    return (await this.repo.forUser(userId)).map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      posture: r.posture,
      reviewedAt: r.reviewedAt,
      updatedAt: r.updatedAt,
    }));
  }
}

function present(r: EndpointRow, now: number): Device {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    os: r.os,
    osVersion: r.osVersion,
    source: r.source,
    checks: checksFor(r.kind).map((check) => ({ check, answer: r.posture[check] ?? 'unknown' })),
    reviewedAt: r.reviewedAt,
    reviewDue: r.reviewedAt === null || now - r.reviewedAt > DEVICE_REVIEW_DAYS * DAY,
    lastSeen: r.lastSeen,
    createdAt: r.createdAt,
    checkin: {
      enrolled: r.tokenHash !== null,
      codePending: r.enrollHash !== null && (r.enrollExpiresAt ?? 0) > now,
      agentVersion: r.agentVersion,
      agentChecks: (r.agentChecks ?? []).filter((c): c is DeviceCheck =>
        (DEVICE_CHECKS as readonly string[]).includes(c),
      ),
      pendingUpdates: r.pendingUpdates,
    },
  };
}
