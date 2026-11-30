import { z } from 'zod';
import { csWrapSchema } from './imports.ts';

/** CLI devices (ADR 0020). */

export const DEVICE_TOKEN_PREFIX = 'hirz_dev_';
export const ENROLL_TTL_MS = 10 * 60_000;
/** base64url of 32 random bytes. */
const token32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const cliDeviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  enrolled: z.boolean(),
  /** Has a device-key CS wrap (unattended sync possible). */
  hasKey: z.boolean(),
  createdAt: z.number(),
  lastSeenAt: z.number().nullable(),
});
export type CliDevice = z.infer<typeof cliDeviceSchema>;
export const cliDeviceListSchema = z.object({ devices: z.array(cliDeviceSchema) });
export type CliDeviceList = z.infer<typeof cliDeviceListSchema>;

export const cliDeviceCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    /** CS wrapped under HKDF(device key) by the browser; omitted when the vault is locked. */
    wrapped: z
      .string()
      .regex(/^[A-Za-z0-9_-]{80}$/)
      .optional(),
  })
  .strict();
/** The enrolment token is returned once; the browser appends the device key to form the code. */
export const cliDeviceCreatedSchema = z.object({ device: cliDeviceSchema, enrollToken: z.string() });

export const cliEnrollSchema = z.object({ enrollToken: token32 }).strict();
export const cliEnrolledSchema = z.object({
  deviceId: z.string(),
  userId: z.string(),
  /** `hirz_dev_<base64url>`; shown once. */
  token: z.string(),
});
export type CliEnrolled = z.infer<typeof cliEnrolledSchema>;

/** What the CLI needs to unlock and import. */
export const cliMeSchema = z.object({
  userId: z.string(),
  handle: z.string(),
  deviceId: z.string(),
  wraps: z.array(csWrapSchema),
  household: z
    .object({ myBoxPublicKey: z.string().nullable(), mySealedHrk: z.string().nullable() })
    .nullable(),
});
export type CliMe = z.infer<typeof cliMeSchema>;
