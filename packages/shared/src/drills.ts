import { z } from 'zod';

/** Recovery fire drills (PLAN §2.3, ADR 0022). Answers only, no free text. */

export const DRILL_ITEMS = ['codes', 'contact', 'backup_key'] as const;
export type DrillItem = (typeof DRILL_ITEMS)[number];
export const DRILL_ANSWERS = ['ok', 'failed', 'skipped'] as const;
export type DrillAnswer = (typeof DRILL_ANSWERS)[number];
export const DRILL_MONTHS = { min: 3, max: 12, default: 6 } as const;
/** A pending drill becomes a finding this long after its due date. */
export const DRILL_GRACE_DAYS = 14;

const answers = z
  .object({
    codes: z.enum(DRILL_ANSWERS).optional(),
    contact: z.enum(DRILL_ANSWERS).optional(),
    backup_key: z.enum(DRILL_ANSWERS).optional(),
  })
  .strict();
export type DrillAnswers = z.infer<typeof answers>;

export const drillCompleteSchema = z.object({ items: answers }).strict();
export type DrillComplete = z.infer<typeof drillCompleteSchema>;

export const drillSettingsSchema = z
  .object({ months: z.number().int().min(DRILL_MONTHS.min).max(DRILL_MONTHS.max) })
  .strict();

export const drillSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  dueAt: z.number(),
  completedAt: z.number().nullable(),
  /** pending; passed / failed once completed. */
  status: z.enum(['pending', 'passed', 'failed']),
  /** Items that apply to the account now (pending) or that were answered (completed). */
  items: z.array(z.enum(DRILL_ITEMS)),
  answers,
});
export type Drill = z.infer<typeof drillSchema>;

export const drillListSchema = z.object({
  months: z.number(),
  /** Pending drills, soonest first. */
  pending: z.array(drillSchema),
  /** Completed drills, newest first (up to 50). */
  history: z.array(drillSchema),
});
export type DrillList = z.infer<typeof drillListSchema>;
