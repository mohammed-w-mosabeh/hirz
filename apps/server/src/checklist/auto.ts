import {
  checksFor,
  isMobile,
  type AutoCheck,
  type DeviceCheck,
  type DeviceKind,
  type DevicePosture,
} from '@hirz/shared';

/** Facts behind the automatic checklist checks (ADR 0015). Pure. */
export interface AutoFacts {
  imports: number;
  /** Merged entries' reuse groups (null = no tag). */
  reuseGroups: readonly (string | null)[];
  criticalAccounts: readonly { methods: readonly string[]; codesStored: boolean }[];
  monitoredEmails: number;
  phoneIds: readonly string[];
  carrierLocked: ReadonlySet<string>;
  /** Home network facts (ADR 0024 amendment 2.6c); absent → the network checks stay manual. */
  network?: {
    wifi: readonly { security: string; wps: string; guestNetwork: string }[];
    routers: readonly { upnp: boolean }[];
    routerSettings?: readonly { autoUpdate: string; firmwareUpdatedAt: number | null }[];
  };
  /** The user's devices (ADR 0030); none → the device checks stay manual. */
  devices?: readonly { kind: DeviceKind; posture: DevicePosture }[];
  now?: number;
}

export function autoChecks(f: AutoFacts): Record<AutoCheck, boolean> {
  const counts = new Map<string, number>();
  for (const g of f.reuseGroups) if (g) counts.set(g, (counts.get(g) ?? 0) + 1);
  const crit = f.criticalAccounts;
  const wifi = f.network?.wifi ?? [];
  const routers = f.network?.routers ?? [];
  const all = <T>(xs: readonly T[], p: (x: T) => boolean) => xs.length > 0 && xs.every(p);
  const devices = f.devices ?? [];
  // Every device the check applies to (of these kinds) answered yes; at least one such device.
  const devs = (check: DeviceCheck, mobile: boolean | null, ...also: DeviceCheck[]) =>
    all(
      devices.filter(
        (d) => checksFor(d.kind).includes(check) && (mobile === null || isMobile(d.kind) === mobile),
      ),
      (d) => [check, ...also].every((c) => d.posture[c] === 'yes'),
    );
  return {
    vault_imported: f.imports > 0,
    unique_passwords: f.imports > 0 && [...counts.values()].every((n) => n <= 1),
    twofa_critical: all(crit, (a) => a.methods.length > 0),
    phishing_resistant_critical: all(
      crit,
      (a) => a.methods.includes('passkey') || a.methods.includes('hardware_key'),
    ),
    recovery_codes_critical: all(crit, (a) => a.codesStored),
    breach_monitoring: f.monitoredEmails > 0,
    carrier_lock: all(f.phoneIds, (id) => f.carrierLocked.has(id)),
    // Every network whose security is known uses WPA2/WPA3.
    wifi_strong: all(
      wifi.filter((w) => w.security !== 'unknown'),
      (w) => w.security === 'wpa2' || w.security === 'wpa3',
    ),
    // WPS known off everywhere, and every router the agent saw has UPnP off.
    wps_upnp_off: all(wifi, (w) => w.wps === 'no') && all(routers, (r) => !r.upnp),
    guest_network: wifi.some((w) => w.guestNetwork === 'yes'),
    // Every router whose update status is known auto-updates or was updated in the last 6 months.
    router_updates: all(
      (f.network?.routerSettings ?? []).filter((r) => r.autoUpdate === 'yes' || r.firmwareUpdatedAt !== null),
      (r) => r.autoUpdate === 'yes' || (f.now ?? Date.now()) - r.firmwareUpdatedAt! <= 183 * 86_400_000,
    ),
    phone_lock: devs('screen_lock', true),
    phone_updates: devs('auto_updates', true, 'os_supported'),
    sim_pin: devs('sim_pin', true),
    os_updates: devs('auto_updates', false, 'os_supported'),
    disk_encryption: devs('disk_encryption', false),
    backups: devs('backup', false),
    firewall: devs('firewall', false),
    standard_user: devs('standard_user', false),
  };
}
