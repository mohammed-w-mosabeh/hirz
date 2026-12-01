import { z } from 'zod';
import { THREAT_PROFILES } from './constants.ts';

/** Security checklist API (PLAN §2.5, ADR 0015). */

export const CHECKLIST_SECTIONS = [
  'authentication',
  'browsing',
  'email',
  'messaging',
  'social',
  'networks',
  'mobile',
  'computers',
  'finance',
  'human',
  'physical',
] as const;
export type ChecklistSection = (typeof CHECKLIST_SECTIONS)[number];
export const CHECKLIST_PRIORITIES = ['essential', 'optional', 'advanced'] as const;
export const CHECKLIST_STATES = ['todo', 'done', 'na'] as const;
export type ChecklistState = (typeof CHECKLIST_STATES)[number];
export const AUTO_CHECKS = [
  'vault_imported',
  'unique_passwords',
  'twofa_critical',
  'phishing_resistant_critical',
  'recovery_codes_critical',
  'breach_monitoring',
  'carrier_lock',
  'wifi_strong',
  'wps_upnp_off',
  'guest_network',
  'router_updates',
  'phone_lock',
  'phone_updates',
  'sim_pin',
  'os_updates',
  'disk_encryption',
  'backups',
  'firewall',
  'standard_user',
] as const;
export type AutoCheck = (typeof AUTO_CHECKS)[number];

export const checklistItemSchema = z.object({
  key: z.string(),
  section: z.enum(CHECKLIST_SECTIONS),
  priority: z.enum(CHECKLIST_PRIORITIES),
  weight: z.number(),
  effortMinutes: z.number(),
  applicable: z.boolean(),
  state: z.enum(CHECKLIST_STATES),
  /** Hirz detected it as done from your data; the answer can't be changed while that holds. */
  autoDone: z.boolean(),
  auto: z.enum(AUTO_CHECKS).nullable(),
  /** The catalog values, before the user's own overrides (custom profile, ADR 0037). */
  defaultWeight: z.number(),
  defaultApplicable: z.boolean(),
  overridden: z.boolean(),
});
export type ChecklistItem = z.infer<typeof checklistItemSchema>;

export const checklistSchema = z.object({
  profile: z.enum(THREAT_PROFILES),
  customized: z.boolean(),
  items: z.array(checklistItemSchema),
  progress: z.object({ done: z.number(), applicable: z.number() }),
});
export type Checklist = z.infer<typeof checklistSchema>;

export const checklistUpdateSchema = z.object({ state: z.enum(CHECKLIST_STATES) }).strict();
