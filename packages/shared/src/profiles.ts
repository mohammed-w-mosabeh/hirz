import { z } from 'zod';
import { THREAT_PROFILES } from './constants.ts';
import { PILLARS } from './findings.ts';

/** Custom profiles: the user's own pillar multipliers and checklist item overrides (PLAN §2.5, ADR 0037). */

export const PILLAR_MULTIPLIER_MIN = 0.25;
export const PILLAR_MULTIPLIER_MAX = 3;
export const ITEM_WEIGHT_MIN = 1;
export const ITEM_WEIGHT_MAX = 5;

const multiplier = z.number().min(PILLAR_MULTIPLIER_MIN).max(PILLAR_MULTIPLIER_MAX).multipleOf(0.05);
const itemKey = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);

export const itemOverrideSchema = z
  .object({
    weight: z.int().min(ITEM_WEIGHT_MIN).max(ITEM_WEIGHT_MAX).optional(),
    applicable: z.boolean().optional(),
  })
  .strict();
export type ItemOverride = z.infer<typeof itemOverrideSchema>;

/** What is stored in `settings_json.profileOverrides`. */
export const profileOverridesSchema = z.object({
  pillars: z.partialRecord(z.enum(PILLARS), multiplier).default({}),
  items: z.record(itemKey, itemOverrideSchema).default({}),
});
export type ProfileOverrides = z.infer<typeof profileOverridesSchema>;

export const profileViewSchema = z.object({
  profile: z.enum(THREAT_PROFILES),
  customized: z.boolean(),
  pillars: z.array(
    z.object({
      pillar: z.enum(PILLARS),
      /** The base profile's multiplier. */
      defaultMultiplier: z.number(),
      multiplier: z.number(),
      overridden: z.boolean(),
      /** Share of the total, 0..100, after renormalising. */
      weight: z.number(),
    }),
  ),
  itemOverrides: z.number(),
});
export type ProfileView = z.infer<typeof profileViewSchema>;

/** `null` resets that pillar to the profile's multiplier. */
export const pillarUpdateSchema = z
  .object({ pillars: z.partialRecord(z.enum(PILLARS), multiplier.nullable()) })
  .strict();

/** `null` resets that field to the item's default. */
export const itemOverrideUpdateSchema = z
  .object({
    weight: z.int().min(ITEM_WEIGHT_MIN).max(ITEM_WEIGHT_MAX).nullable().optional(),
    applicable: z.boolean().nullable().optional(),
  })
  .strict();
