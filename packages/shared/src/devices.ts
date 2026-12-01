import { z } from 'zod';

/** Devices: manual entries with guided checks, later agent check-ins (PLAN §2.8, ADR 0030). */

export const DEVICE_KINDS = ['phone', 'tablet', 'laptop', 'desktop'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];
export const DEVICE_OSES = ['ios', 'android', 'windows', 'macos', 'linux', 'chromeos', 'other'] as const;
export type DeviceOs = (typeof DEVICE_OSES)[number];
export const DEVICE_ANSWERS = ['yes', 'no', 'unknown'] as const;
export type DeviceAnswer = (typeof DEVICE_ANSWERS)[number];

export const DEVICE_CHECKS = [
  'os_supported',
  'auto_updates',
  'screen_lock',
  'disk_encryption',
  'official_apps',
  'find_my',
  'backup',
  'firewall',
  'sim_pin',
  'standard_user',
] as const;
export type DeviceCheck = (typeof DEVICE_CHECKS)[number];

const MOBILE: readonly DeviceKind[] = ['phone', 'tablet'];
const COMPUTER: readonly DeviceKind[] = ['laptop', 'desktop'];

/** Which checks a device of this kind answers. Mobile disk encryption comes with the screen lock. */
export const CHECK_KINDS: Record<DeviceCheck, readonly DeviceKind[]> = {
  os_supported: DEVICE_KINDS,
  auto_updates: DEVICE_KINDS,
  screen_lock: DEVICE_KINDS,
  disk_encryption: COMPUTER,
  official_apps: MOBILE,
  find_my: ['phone', 'tablet', 'laptop'],
  backup: DEVICE_KINDS,
  firewall: COMPUTER,
  sim_pin: ['phone'],
  standard_user: COMPUTER,
};

export const checksFor = (kind: DeviceKind): DeviceCheck[] =>
  DEVICE_CHECKS.filter((c) => CHECK_KINDS[c].includes(kind));
export const isMobile = (kind: DeviceKind) => MOBILE.includes(kind);

export const devicePostureSchema = z.partialRecord(z.enum(DEVICE_CHECKS), z.enum(DEVICE_ANSWERS));
export type DevicePosture = z.infer<typeof devicePostureSchema>;

/** Guided checks are due again after this long (ADR 0030). */
export const DEVICE_REVIEW_DAYS = 180;
export const MAX_DEVICES = 50;

const name = z.string().trim().min(1).max(80);
const osVersion = z.string().trim().max(40).nullable();

export const deviceCreateSchema = z
  .object({
    name,
    kind: z.enum(DEVICE_KINDS),
    os: z.enum(DEVICE_OSES),
    osVersion: osVersion.optional(),
  })
  .strict();
export type DeviceCreate = z.infer<typeof deviceCreateSchema>;

export const deviceEditSchema = z
  .object({
    name: name.optional(),
    os: z.enum(DEVICE_OSES).optional(),
    osVersion: osVersion.optional(),
    /** Merged into the stored answers. */
    posture: devicePostureSchema.optional(),
    /** The user went through the guided checks now. */
    reviewed: z.literal(true).optional(),
  })
  .strict();
export type DeviceEdit = z.infer<typeof deviceEditSchema>;

export const deviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(DEVICE_KINDS),
  os: z.enum(DEVICE_OSES),
  osVersion: z.string().nullable(),
  source: z.enum(['manual', 'agent']),
  /** Applicable checks with their answers (missing = unknown). */
  checks: z.array(z.object({ check: z.enum(DEVICE_CHECKS), answer: z.enum(DEVICE_ANSWERS) })),
  reviewedAt: z.number().nullable(),
  reviewDue: z.boolean(),
  lastSeen: z.number().nullable(),
  createdAt: z.number(),
});
export type Device = z.infer<typeof deviceSchema>;
export const deviceListSchema = z.object({ devices: z.array(deviceSchema) });
export type DeviceList = z.infer<typeof deviceListSchema>;

/** The finding a "no" answer raises (ADR 0030). */
export const DEVICE_CHECK_KIND = {
  os_supported: 'dev_os_unsupported',
  auto_updates: 'dev_no_auto_updates',
  screen_lock: 'dev_no_screen_lock',
  disk_encryption: 'dev_unencrypted',
  official_apps: 'dev_unofficial_apps',
  find_my: 'dev_no_find_my',
  backup: 'dev_no_backup',
  firewall: 'dev_no_firewall',
  sim_pin: 'dev_no_sim_pin',
  standard_user: 'dev_admin_user',
} as const satisfies Record<DeviceCheck, string>;
