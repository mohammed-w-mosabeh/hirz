import { z } from 'zod';

/** Achievements / badges, opt-out (PLAN §2.5, ADR 0036). Earned once, kept with the date. */
export const ACHIEVEMENTS = [
  'first_import',
  'unique_passwords',
  'critical_2fa',
  'phishing_resistant',
  'recovery_ready',
  'first_drill',
  'device_secured',
  'broker_request',
  'family',
  'score_70',
  'score_90',
  'streak_4',
  'first_program',
  'all_programs',
] as const;
export type AchievementKey = (typeof ACHIEVEMENTS)[number];

export const achievementListSchema = z.object({
  enabled: z.boolean(),
  achievements: z.array(z.object({ key: z.enum(ACHIEVEMENTS), earnedAt: z.number().nullable() })),
});
export type AchievementList = z.infer<typeof achievementListSchema>;
export const achievementSettingsSchema = z.object({ enabled: z.boolean() }).strict();
