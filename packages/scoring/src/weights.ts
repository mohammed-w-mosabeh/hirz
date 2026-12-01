import type { FindingKind, Pillar, ThreatProfile, Tier, TwofaMethod } from '@hirz/shared';

/**
 * Every number the score depends on (PLAN §8, ADR 0014). Changing a value here changes scores:
 * update the golden tests and the "why this score" copy together.
 */

/** Everyday profile, sum = 100. */
export const PILLAR_WEIGHTS: Record<Pillar, number> = {
  critical: 25,
  passwords: 20,
  identity: 15,
  twofa: 15,
  checklist: 10,
  network: 10,
  devices: 5,
};

/** Threat profiles multiply pillar weights, then the weights are renormalised. */
export const PROFILE_MULTIPLIERS: Record<ThreatProfile, Partial<Record<Pillar, number>>> = {
  everyday: {},
  elevated: { critical: 1.2, identity: 1.2, passwords: 1.1 },
  high_risk: { critical: 1.4, identity: 1.3, network: 1.2, devices: 1.6 },
};

export const TIER_MULTIPLIER: Record<Tier, number> = { critical: 3, high: 2, normal: 1 };

export interface KindWeight {
  pillar: Pillar;
  /** Default severity (0..1); some kinds compute theirs from the facts. */
  severity: number;
  effortMinutes: number;
}

export const KINDS: Record<FindingKind, KindWeight> = {
  pw_breached: { pillar: 'passwords', severity: 1.0, effortMinutes: 10 },
  pw_changed_since_breach: { pillar: 'passwords', severity: 0.9, effortMinutes: 10 },
  pw_reused: { pillar: 'passwords', severity: 0.7, effortMinutes: 10 },
  // Same password as another household member (ADR 0019): a leak of either account exposes both.
  pw_household_reused: { pillar: 'passwords', severity: 0.6, effortMinutes: 10 },
  pw_weak: { pillar: 'passwords', severity: 0.6, effortMinutes: 5 },
  pw_insecure_url: { pillar: 'passwords', severity: 0.3, effortMinutes: 5 },
  pw_stale: { pillar: 'passwords', severity: 0.2, effortMinutes: 5 },
  twofa_missing: { pillar: 'twofa', severity: 1.0, effortMinutes: 10 },
  twofa_weak: { pillar: 'twofa', severity: 0.5, effortMinutes: 10 },
  passkey_unused: { pillar: 'twofa', severity: 0.2, effortMinutes: 5 },
  // The four critical-account items add up to 1.0 per account.
  crit_phishing_resistant: { pillar: 'critical', severity: 0.4, effortMinutes: 15 },
  crit_recovery_codes: { pillar: 'critical', severity: 0.25, effortMinutes: 10 },
  crit_recovery_contact: { pillar: 'critical', severity: 0.15, effortMinutes: 5 },
  crit_sms: { pillar: 'critical', severity: 0.2, effortMinutes: 10 },
  // One enrolled key and no other way back in (ADR 0022).
  crit_single_key: { pillar: 'critical', severity: 0.25, effortMinutes: 15 },
  // Recovery fire drills (ADR 0022): overdue by more than the grace period, or the last one failed.
  drill_overdue: { pillar: 'critical', severity: 0.15, effortMinutes: 15 },
  drill_failed: { pillar: 'critical', severity: 0.3, effortMinutes: 20 },
  breach_unresolved: { pillar: 'identity', severity: 0.5, effortMinutes: 15 },
  // Malware captured logins on a device (ADR 0023): active session-theft risk.
  infostealer_hit: { pillar: 'identity', severity: 1.0, effortMinutes: 60 },
  service_breached: { pillar: 'identity', severity: 0.8, effortMinutes: 20 },
  // Home network (ADR 0024).
  net_device_unknown: { pillar: 'network', severity: 0.2, effortMinutes: 5 },
  net_risky_port: { pillar: 'network', severity: 0.6, effortMinutes: 20 },
  net_agent_offline: { pillar: 'network', severity: 0.3, effortMinutes: 10 },
  net_upnp_enabled: { pillar: 'network', severity: 0.3, effortMinutes: 10 },
  net_upnp_mapping: { pillar: 'network', severity: 0.6, effortMinutes: 15 },
  // Open or WEP; WPA (v1) uses 0.6 (ADR 0024 amendment 2.6c).
  net_wifi_weak: { pillar: 'network', severity: 1.0, effortMinutes: 15 },
  net_wps_on: { pillar: 'network', severity: 0.4, effortMinutes: 10 },
  net_router_default_password: { pillar: 'network', severity: 0.5, effortMinutes: 10 },
  net_iot_main_network: { pillar: 'network', severity: 0.3, effortMinutes: 30 },
  net_router_remote_admin: { pillar: 'network', severity: 0.8, effortMinutes: 10 },
  net_router_firmware_old: { pillar: 'network', severity: 0.5, effortMinutes: 20 },
  // Any port open from the internet 0.6; a risky service (telnet, SMB, RDP…) 1.0 (amendment 2.6e).
  net_exposed_port: { pillar: 'network', severity: 1.0, effortMinutes: 20 },
  net_router_admin_exposed: { pillar: 'network', severity: 0.8, effortMinutes: 10 },
  // Owned domains (ADR 0025), in the "Network & domains" pillar.
  dom_spf_missing: { pillar: 'network', severity: 0.6, effortMinutes: 15 },
  dom_spf_weak: { pillar: 'network', severity: 0.5, effortMinutes: 15 },
  dom_dmarc_missing: { pillar: 'network', severity: 0.6, effortMinutes: 15 },
  dom_dmarc_weak: { pillar: 'network', severity: 0.3, effortMinutes: 15 },
  dom_dkim_missing: { pillar: 'network', severity: 0.4, effortMinutes: 30 },
  dom_mail_tls: { pillar: 'network', severity: 0.2, effortMinutes: 45 },
  dom_caa_missing: { pillar: 'network', severity: 0.1, effortMinutes: 10 },
  dom_dnssec_off: { pillar: 'network', severity: 0.2, effortMinutes: 20 },
  dom_dangling_cname: { pillar: 'network', severity: 1.0, effortMinutes: 15 },
  // RDAP / TLS / HTTPS (amendment 2.7b). Expiry: ≤ 7 days (or expired) 1.0, ≤ 30 days 0.6.
  dom_expiring: { pillar: 'network', severity: 1.0, effortMinutes: 10 },
  dom_transfer_unlocked: { pillar: 'network', severity: 0.3, effortMinutes: 5 },
  dom_cert_invalid: { pillar: 'network', severity: 1.0, effortMinutes: 20 },
  // ≤ 3 days 1.0, ≤ 14 days 0.8.
  dom_cert_expiring: { pillar: 'network', severity: 0.8, effortMinutes: 15 },
  dom_tls_old: { pillar: 'network', severity: 0.4, effortMinutes: 30 },
  dom_hsts_missing: { pillar: 'network', severity: 0.2, effortMinutes: 10 },
  dom_securitytxt_missing: { pillar: 'network', severity: 0.05, effortMinutes: 10 },
  // A registered lookalike of an owned domain (amendment 2.7c): review, report, or accept.
  dom_lookalike: { pillar: 'network', severity: 0.3, effortMinutes: 15 },
  // An account that opens many others (or a critical one) isn't treated as critical (ADR 0027).
  crit_blast_hub: { pillar: 'critical', severity: 0.5, effortMinutes: 5 },
  // An account the user marked dormant: delete it to shrink what can leak (ADR 0028).
  acc_dormant: { pillar: 'identity', severity: 0.2, effortMinutes: 15 },
  // A critical account shares its sign-in email with everyday accounts (ADR 0028).
  id_critical_email_shared: { pillar: 'identity', severity: 0.4, effortMinutes: 45 },
  // Devices (ADR 0030): a "no" on a guided check or an agent check-in.
  dev_os_unsupported: { pillar: 'devices', severity: 1.0, effortMinutes: 60 },
  dev_no_auto_updates: { pillar: 'devices', severity: 0.6, effortMinutes: 5 },
  dev_no_screen_lock: { pillar: 'devices', severity: 0.9, effortMinutes: 5 },
  dev_unencrypted: { pillar: 'devices', severity: 0.8, effortMinutes: 30 },
  dev_unofficial_apps: { pillar: 'devices', severity: 0.6, effortMinutes: 20 },
  dev_no_find_my: { pillar: 'devices', severity: 0.3, effortMinutes: 5 },
  dev_no_backup: { pillar: 'devices', severity: 0.4, effortMinutes: 20 },
  dev_no_firewall: { pillar: 'devices', severity: 0.3, effortMinutes: 5 },
  dev_no_sim_pin: { pillar: 'devices', severity: 0.2, effortMinutes: 5 },
  dev_admin_user: { pillar: 'devices', severity: 0.2, effortMinutes: 20 },
  dev_review_due: { pillar: 'devices', severity: 0.1, effortMinutes: 10 },
  // Self-hosted services on the Hirz host (ADR 0031): instance admins only.
  svc_admin_exposed: { pillar: 'network', severity: 0.8, effortMinutes: 15 },
  svc_db_exposed: { pillar: 'network', severity: 0.9, effortMinutes: 15 },
  svc_docker_socket: { pillar: 'network', severity: 0.7, effortMinutes: 20 },
  svc_privileged: { pillar: 'network', severity: 0.5, effortMinutes: 20 },
  svc_host_network: { pillar: 'network', severity: 0.2, effortMinutes: 15 },
  svc_image_old: { pillar: 'network', severity: 0.3, effortMinutes: 15 },
  // Apps connected to a sign-in platform not reviewed for 180 days (ADR 0032).
  apps_review_due: { pillar: 'identity', severity: 0.25, effortMinutes: 15 },
  // A data broker hasn't answered a deletion request in time (ADR 0033).
  broker_reply_overdue: { pillar: 'identity', severity: 0.15, effortMinutes: 10 },
  // Your handle is on sites missing from your inventory: accounts you may have forgotten (ADR 0034).
  id_handle_accounts: { pillar: 'identity', severity: 0.1, effortMinutes: 15 },
  // Severity = item weight / 3; effort comes from the checklist item (ADR 0015).
  checklist_item: { pillar: 'checklist', severity: 1.0, effortMinutes: 10 },
};

/** Best method counts. An SMS fallback on a critical account caps the factor at 0.6. */
export const TWOFA_FACTOR: Record<TwofaMethod | 'none', number> = {
  none: 0,
  sms: 0.3,
  email: 0.4,
  totp: 0.8,
  push: 0.8,
  hardware_key: 1.0,
  passkey: 1.0,
};
export const CRITICAL_SMS_FALLBACK_CAP = 0.6;
/** A best factor below this is a `twofa_weak` finding. */
export const TWOFA_STRONG = 0.8;

/** Breach severity by HIBP data class (lowercase). Unknown classes count as email-only. */
export const BREACH_CLASS_SEVERITY: Record<string, number> = {
  passwords: 1.0,
  'password hints': 0.9,
  'historical passwords': 1.0,
  'auth tokens': 1.0,
  'session tokens': 1.0,
  'browser cookies': 1.0,
  'government issued ids': 1.0,
  'passport numbers': 1.0,
  'social security numbers': 1.0,
  'national ids': 1.0,
  'credit cards': 1.0,
  'bank account numbers': 1.0,
  'security questions and answers': 0.9,
  'phone numbers': 0.5,
  'physical addresses': 0.4,
  'dates of birth': 0.4,
  'email addresses': 0.2,
};
export const BREACH_DEFAULT_SEVERITY = 0.2;
/** Stealer-log breaches are active session theft (PLAN §2.2). */
export const BREACH_FLAG_SEVERITY: Record<string, number> = { stealerLog: 1.0 };

/** Default password age before `pw_stale` (months). */
export const STALE_MONTHS = 24;
export const MAX_WEEKLY_TASKS = 5;
export const MAX_TASKS_PER_KIND = 2;
