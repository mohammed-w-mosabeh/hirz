import { z } from 'zod';
import { TIERS } from './accounts.ts';

/** Findings, score and weekly plan API (PLAN §8, ADR 0014). */

export const PILLARS = [
  'critical',
  'passwords',
  'identity',
  'twofa',
  'checklist',
  'network',
  'devices',
] as const;
export type Pillar = (typeof PILLARS)[number];

export const FINDING_KINDS = [
  'pw_breached',
  'pw_changed_since_breach',
  'pw_reused',
  'pw_household_reused',
  'pw_weak',
  'pw_insecure_url',
  'pw_stale',
  'twofa_missing',
  'twofa_weak',
  'passkey_unused',
  'crit_phishing_resistant',
  'crit_recovery_codes',
  'crit_recovery_contact',
  'crit_sms',
  'crit_single_key',
  'drill_overdue',
  'drill_failed',
  'breach_unresolved',
  'infostealer_hit',
  'net_device_unknown',
  'net_risky_port',
  'net_agent_offline',
  'net_upnp_enabled',
  'net_upnp_mapping',
  'net_wifi_weak',
  'net_wps_on',
  'net_router_default_password',
  'net_iot_main_network',
  'net_router_remote_admin',
  'net_router_firmware_old',
  'net_exposed_port',
  'net_router_admin_exposed',
  'dom_spf_missing',
  'dom_spf_weak',
  'dom_dmarc_missing',
  'dom_dmarc_weak',
  'dom_dkim_missing',
  'dom_mail_tls',
  'dom_caa_missing',
  'dom_dnssec_off',
  'dom_dangling_cname',
  'dom_expiring',
  'dom_transfer_unlocked',
  'dom_cert_invalid',
  'dom_cert_expiring',
  'dom_tls_old',
  'dom_hsts_missing',
  'dom_securitytxt_missing',
  'dom_lookalike',
  'crit_blast_hub',
  'acc_dormant',
  'id_critical_email_shared',
  'dev_os_unsupported',
  'dev_no_auto_updates',
  'dev_no_screen_lock',
  'dev_unencrypted',
  'dev_unofficial_apps',
  'dev_no_find_my',
  'dev_no_backup',
  'dev_no_firewall',
  'dev_no_sim_pin',
  'dev_admin_user',
  'dev_review_due',
  'svc_admin_exposed',
  'svc_db_exposed',
  'svc_docker_socket',
  'svc_privileged',
  'svc_host_network',
  'svc_image_old',
  'apps_review_due',
  'broker_reply_overdue',
  'id_handle_accounts',
  'service_breached',
  'checklist_item',
] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

export const FINDING_STATUSES = ['open', 'snoozed', 'resolved', 'ignored'] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];
export const SUBJECT_TYPES = [
  'account',
  'entry',
  'identity_breach',
  'account_breach',
  'checklist_item',
  'infostealer_hit',
  'net_device',
  'agent',
  'network',
  'domain',
  'lookalike_hit',
  'identity',
  'device',
  'container',
  'platform',
  'broker_request',
] as const;
export type SubjectType = (typeof SUBJECT_TYPES)[number];

export const findingSchema = z.object({
  id: z.string(),
  pillar: z.enum(PILLARS),
  kind: z.enum(FINDING_KINDS),
  severity: z.number(),
  tier: z.enum(TIERS),
  status: z.enum(FINDING_STATUSES),
  subject: z.object({
    type: z.enum(SUBJECT_TYPES),
    id: z.string(),
    /** Display name (account label, breach title); null when the subject is gone. */
    label: z.string().nullable(),
    domain: z.string().nullable(),
    accountId: z.string().nullable(),
  }),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  /** https guide for fixing it (2FA / passkey docs from the datasets). */
  fixUrl: z.string().nullable(),
  /** Score points this finding currently costs (0 when not counted). */
  pointsLost: z.number(),
  firstSeen: z.number(),
  lastSeen: z.number(),
  resolvedAt: z.number().nullable(),
  snoozedUntil: z.number().nullable(),
});
export type Finding = z.infer<typeof findingSchema>;
export const findingListSchema = z.object({ findings: z.array(findingSchema) });
export type FindingList = z.infer<typeof findingListSchema>;

export const findingActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('resolve') }).strict(),
  z.object({ action: z.literal('ignore') }).strict(),
  z.object({ action: z.literal('reopen') }).strict(),
  z.object({ action: z.literal('snooze'), days: z.number().int().min(1).max(365) }).strict(),
]);

export const pillarScoreSchema = z.object({
  pillar: z.enum(PILLARS),
  /** Normalised share of the total (0..1) after the profile multiplier; 0 when the pillar has no data. */
  weight: z.number(),
  score: z.number().nullable(),
  penalty: z.number(),
  cap: z.number(),
});
export const scoreSchema = z.object({
  total: z.number().nullable(),
  coverage: z.number(),
  profile: z.string(),
  pillars: z.array(pillarScoreSchema),
});
export type Score = z.infer<typeof scoreSchema>;

export const scoreExplainSchema = scoreSchema.extend({
  contributions: z.array(
    z.object({
      findingId: z.string(),
      pillar: z.enum(PILLARS),
      kind: z.enum(FINDING_KINDS),
      pointsLost: z.number(),
    }),
  ),
});
export type ScoreExplain = z.infer<typeof scoreExplainSchema>;

export const scoreHistorySchema = z.object({
  points: z.array(z.object({ date: z.string(), total: z.number().nullable(), coverage: z.number() })),
});
export type ScoreHistory = z.infer<typeof scoreHistorySchema>;

export const TASK_STATUSES = ['open', 'done', 'skipped'] as const;
export const taskSchema = z.object({
  id: z.string(),
  weekStart: z.string(),
  status: z.enum(TASK_STATUSES),
  effortMinutes: z.number(),
  /** Expected score gain in points. */
  riskReduction: z.number(),
  completedAt: z.number().nullable(),
  rolledOver: z.boolean(),
  finding: findingSchema,
});
export type Task = z.infer<typeof taskSchema>;
export const weekSchema = z.object({ weekStart: z.string(), tasks: z.array(taskSchema), streak: z.number() });
export type Week = z.infer<typeof weekSchema>;
export const taskUpdateSchema = z.object({ status: z.enum(TASK_STATUSES) }).strict();

export const activitySchema = z.object({
  days: z.array(z.object({ date: z.string(), count: z.number() })),
  streak: z.number(),
});
export type Activity = z.infer<typeof activitySchema>;
