import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { newId } from '@hirz/db';
import {
  cliDeviceCreatedSchema,
  cliDeviceCreateSchema,
  cliDeviceListSchema,
  cliEnrolledSchema,
  cliEnrollSchema,
  cliMeSchema,
  DEVICE_TOKEN_PREFIX,
  ENROLL_TTL_MS,
  HirzError,
  type CliDevice,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import { sha256Hex, type CliDeviceRow } from '../repos/cli-devices.ts';

const idParams = z.object({ id: z.string().min(1).max(64) });
const MAX_DEVICES = 10;
const token32 = () => randomBytes(32).toString('base64url');

/** CLI device enrolment and the CLI's own read endpoint (ADR 0020). */
export function cliRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();

  const toApi = async (row: CliDeviceRow): Promise<CliDevice> => ({
    id: row.id,
    name: row.name,
    enrolled: !!row.tokenHash,
    hasKey: (await ctx.vault.wraps(row.userId)).some((w) => w.kind === 'device' && w.credentialId === row.id),
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
  });

  r.get(
    '/api/v1/cli/devices',
    { config: { policy: 'user' }, schema: { tags: ['cli'], response: { 200: cliDeviceListSchema } } },
    async (req) => ({
      devices: await Promise.all((await ctx.cliDevices.forUser(req.auth!.user.id)).map(toApi)),
    }),
  );

  r.post(
    '/api/v1/cli/devices',
    {
      config: { policy: 'user', reauth: true, rateLimit: { max: 10, timeWindow: '1 hour' } },
      schema: { tags: ['cli'], body: cliDeviceCreateSchema, response: { 200: cliDeviceCreatedSchema } },
    },
    async (req) => {
      const auth = req.auth!;
      if ((await ctx.cliDevices.forUser(auth.user.id)).length >= MAX_DEVICES) throw new HirzError('conflict');
      // A device wrap only makes sense next to an existing Client Secret (ADR 0012).
      if (req.body.wrapped && (await ctx.vault.wraps(auth.user.id)).length === 0)
        throw new HirzError('conflict', 'set up vault analysis first');
      const now = Date.now();
      const enrollToken = token32();
      const row: CliDeviceRow = {
        id: newId('cli'),
        userId: auth.user.id,
        name: req.body.name,
        enrollHash: sha256Hex(enrollToken),
        enrollExpiresAt: now + ENROLL_TTL_MS,
        tokenHash: null,
        createdAt: now,
        enrolledAt: null,
        lastSeenAt: null,
      };
      await ctx.cliDevices.insert(row);
      if (req.body.wrapped)
        await ctx.vault.addWrap({
          id: newId('csw'),
          userId: auth.user.id,
          kind: 'device',
          credentialId: row.id,
          salt: null,
          wrapped: req.body.wrapped,
          createdAt: now,
        });
      await ctx.audit.append({
        action: 'cli.device_created',
        actor: auth.user.id,
        target: row.id,
        ipHash: auth.session.ipHash,
        meta: { withKey: !!req.body.wrapped },
      });
      return { device: await toApi(row), enrollToken };
    },
  );

  r.delete(
    '/api/v1/cli/devices/:id',
    { config: { policy: 'user', reauth: true }, schema: { tags: ['cli'], params: idParams } },
    async (req, reply) => {
      const auth = req.auth!;
      const row = await ctx.cliDevices.ownedBy(auth.user.id, req.params.id);
      if (!row) throw new HirzError('not_found');
      await ctx.vault.deleteDeviceWrap(auth.user.id, row.id);
      await ctx.cliDevices.delete(row.id);
      await ctx.audit.append({ action: 'cli.device_revoked', actor: auth.user.id, target: row.id });
      return reply.status(204).send();
    },
  );

  /** One-time enrolment token → device token. Unknown, used and expired tokens look the same. */
  r.post(
    '/api/v1/cli/enroll',
    {
      config: { policy: 'public', rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['cli'], body: cliEnrollSchema, response: { 200: cliEnrolledSchema } },
    },
    async (req) => {
      const row = await ctx.cliDevices.byEnrollHash(sha256Hex(req.body.enrollToken));
      if (!row || !row.enrollExpiresAt || row.enrollExpiresAt <= Date.now())
        throw new HirzError('invalid_credentials', 'enrolment code not valid');
      const token = `${DEVICE_TOKEN_PREFIX}${token32()}`;
      await ctx.cliDevices.update(row.id, {
        enrollHash: null,
        enrollExpiresAt: null,
        tokenHash: sha256Hex(token),
        enrolledAt: Date.now(),
      });
      await ctx.audit.append({
        action: 'cli.device_enrolled',
        actor: row.userId,
        target: row.id,
        ipHash: await ctx.ipHash(req.ip),
      });
      return { deviceId: row.id, userId: row.userId, token };
    },
  );

  r.get(
    '/api/v1/cli/me',
    { config: { policy: 'user', cli: true }, schema: { tags: ['cli'], response: { 200: cliMeSchema } } },
    async (req) => {
      const auth = req.auth!;
      if (!auth.deviceId) throw new HirzError('forbidden', 'CLI device token required');
      const m = await ctx.householdService.membershipOf(auth.user.id);
      // Only this device's key wrap and the passphrase wrap: passkey wraps are useless to the CLI.
      const wraps = (await ctx.vault.wraps(auth.user.id)).filter(
        (w) => w.kind === 'passphrase' || (w.kind === 'device' && w.credentialId === auth.deviceId),
      );
      return {
        userId: auth.user.id,
        handle: auth.user.handle,
        deviceId: auth.deviceId,
        wraps: wraps.map((w) => ({
          id: w.id,
          kind: w.kind,
          credentialId: w.credentialId,
          salt: w.salt,
          wrapped: w.wrapped,
          createdAt: w.createdAt,
        })),
        household: m ? { myBoxPublicKey: m.me.boxPublicKey, mySealedHrk: m.me.hrkWrapped } : null,
      };
    },
  );
}
