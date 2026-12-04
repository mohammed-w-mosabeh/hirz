import { z } from 'zod';
import { checklistItemSchema, CHECKLIST_STATES } from './checklist.ts';
import { taskSchema, TASK_STATUSES } from './findings.ts';

/** Household assist sessions (ADR 0041). */
export const ASSIST_REQUEST_TTL_MS = 15 * 60_000;
export const ASSIST_SESSION_MS = 2 * 3_600_000;

export const assistSessionSchema = z.object({
  id: z.string(),
  adminId: z.string(),
  adminName: z.string(),
  memberId: z.string(),
  memberName: z.string(),
  status: z.enum(['requested', 'active']),
  /** Which side the caller is on. */
  as: z.enum(['admin', 'member']),
  createdAt: z.number(),
  expiresAt: z.number(),
});
export type AssistSession = z.infer<typeof assistSessionSchema>;

export const assistListSchema = z.object({ sessions: z.array(assistSessionSchema) });
export type AssistList = z.infer<typeof assistListSchema>;

/** What the admin works through during an active session. */
export const assistViewSchema = z.object({
  session: assistSessionSchema,
  tasks: z.array(taskSchema),
  checklist: z.array(checklistItemSchema),
});
export type AssistView = z.infer<typeof assistViewSchema>;

export const assistChecklistUpdateSchema = z.object({ state: z.enum(CHECKLIST_STATES) }).strict();
export const assistTaskUpdateSchema = z.object({ status: z.enum(TASK_STATUSES) }).strict();
