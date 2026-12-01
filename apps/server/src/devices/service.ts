import type { DeviceFact } from '@hirz/findings';
import {
  checksFor,
  DEVICE_REVIEW_DAYS,
  HirzError,
  MAX_DEVICES,
  type Device,
  type DeviceCreate,
  type DeviceList,
  type DeviceEdit,
} from '@hirz/shared';
import { newId } from '@hirz/db';
import type { EndpointRow, EndpointsRepo } from '../repos/endpoints.ts';

const DAY = 86_400_000;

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
  };
}
