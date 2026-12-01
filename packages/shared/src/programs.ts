import { z } from 'zod';

/** Guided multi-week programs (PLAN §2.5, ADR 0035). */

/** Conditions a `check` step can use; evaluated on the server from the user's own data. */
export const PROGRAM_CHECKS = [
  'email_account_critical',
  'connected_apps_reviewed',
  'drill_done',
  'household_created',
  'household_members',
  'device_added',
  'broker_request',
  'username_added',
  'domain_added',
] as const;
export type ProgramCheck = (typeof PROGRAM_CHECKS)[number];
export const PROGRAM_STEP_KINDS = ['checklist', 'check', 'manual'] as const;

export const programStepSchema = z.object({
  /** Unique within the program: `<kind>:<ref>`. */
  id: z.string(),
  kind: z.enum(PROGRAM_STEP_KINDS),
  ref: z.string(),
  week: z.number(),
  done: z.boolean(),
  /** Its week has started (or the program isn't joined yet: everything is shown). */
  open: z.boolean(),
});
export type ProgramStep = z.infer<typeof programStepSchema>;

export const programSchema = z.object({
  key: z.string(),
  minutes: z.number(),
  weeks: z.number(),
  steps: z.array(programStepSchema),
  enrollment: z
    .object({ startedAt: z.number(), completedAt: z.number().nullable(), currentWeek: z.number() })
    .nullable(),
});
export type Program = z.infer<typeof programSchema>;
export const programListSchema = z.object({ programs: z.array(programSchema) });
export type ProgramList = z.infer<typeof programListSchema>;
export const programStepUpdateSchema = z.object({ done: z.boolean() }).strict();
