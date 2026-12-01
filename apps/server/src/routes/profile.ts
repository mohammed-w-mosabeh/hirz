import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { pillarMultipliers, PROFILE_MULTIPLIERS, profileWeights } from '@hirz/scoring';
import {
  checklistSchema,
  HirzError,
  itemOverrideUpdateSchema,
  PILLARS,
  pillarUpdateSchema,
  profileViewSchema,
  type ProfileOverrides,
  type ProfileView,
  type ThreatProfile,
} from '@hirz/shared';
import type { AppContext } from '../context.ts';
import type { UserRow } from '../repos/users.ts';
import { isCustomized, profileOverrides, tidy } from '../profiles/overrides.ts';

const keyParams = z.object({ itemKey: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/) });

export function profileView(u: Pick<UserRow, 'threatProfile' | 'settingsJson'>): ProfileView {
  const profile = u.threatProfile as ThreatProfile;
  const o = profileOverrides(u);
  const m = pillarMultipliers(profile, o.pillars);
  const w = profileWeights(profile, o.pillars);
  return {
    profile,
    customized: isCustomized(o),
    pillars: PILLARS.map((pillar) => ({
      pillar,
      defaultMultiplier: PROFILE_MULTIPLIERS[profile][pillar] ?? 1,
      multiplier: m[pillar],
      overridden: o.pillars[pillar] !== undefined,
      weight: Math.round(w[pillar] * 1000) / 10,
    })),
    itemOverrides: Object.keys(o.items).length,
  };
}

/** Custom profiles: pillar multipliers and checklist item overrides (PLAN §2.5, ADR 0037). */
export function profileRoutes(app: FastifyInstance, ctx: AppContext): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const save = async (user: UserRow, o: ProfileOverrides) => {
    const settingsJson = { ...user.settingsJson, profileOverrides: tidy(o) };
    await ctx.users.update(user.id, { settingsJson });
    return { ...user, settingsJson };
  };

  r.get(
    '/api/v1/profile',
    { config: { policy: 'user' }, schema: { tags: ['checklist'], response: { 200: profileViewSchema } } },
    async (req) => profileView(req.auth!.user),
  );

  r.put(
    '/api/v1/profile/pillars',
    {
      config: { policy: 'user' },
      schema: { tags: ['checklist'], body: pillarUpdateSchema, response: { 200: profileViewSchema } },
    },
    async (req) => {
      const user = req.auth!.user;
      const o = profileOverrides(user);
      const pillars = { ...o.pillars };
      for (const [p, v] of Object.entries(req.body.pillars) as [keyof typeof pillars, number | null][]) {
        if (v === null) delete pillars[p];
        else pillars[p] = v;
      }
      return profileView(await save(user, { ...o, pillars }));
    },
  );

  /** Back to the plain base profile: every pillar and item override goes. */
  r.delete(
    '/api/v1/profile/custom',
    { config: { policy: 'user' }, schema: { tags: ['checklist'], response: { 200: profileViewSchema } } },
    async (req) => profileView(await save(req.auth!.user, { pillars: {}, items: {} })),
  );

  r.put(
    '/api/v1/checklist/:itemKey/override',
    {
      config: { policy: 'user', rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: {
        tags: ['checklist'],
        params: keyParams,
        body: itemOverrideUpdateSchema,
        response: { 200: checklistSchema },
      },
    },
    async (req) => {
      const { itemKey } = req.params;
      if (!ctx.checklistCatalog.some((c) => c.key === itemKey)) throw new HirzError('not_found');
      const user = req.auth!.user;
      const o = profileOverrides(user);
      const item = { ...o.items[itemKey] };
      for (const f of ['weight', 'applicable'] as const) {
        const v = req.body[f];
        if (v === null) delete item[f];
        else if (v !== undefined) (item as Record<string, unknown>)[f] = v;
      }
      const updated = await save(user, { ...o, items: { ...o.items, [itemKey]: item } });
      return (await ctx.findingsService.evaluate(updated)).checklist;
    },
  );
}
