import { exportAssist } from '../households/assist.ts';
import { listSecurityKeys } from '../accounts/keys.ts';
import { listHits } from '../breaches/hits.ts';
import type { AppContext } from '../context.ts';
import { identityAad } from '../repos/identities.ts';
import type { UserRow } from '../repos/users.ts';
import { toApiUser } from '../repos/users.ts';

import { achievementsEnabled } from '../achievements/service.ts';
import { profileOverrides } from '../profiles/overrides.ts';
/**
 * Full JSON export of one user's data (PLAN §2.12, ADR 0017). Decrypted where the user can read it in
 * the app; never credentials, sessions, Client Secret wraps or notification secrets.
 */
export async function exportUser(ctx: AppContext, user: UserRow, now = Date.now()) {
  const identities = await ctx.identities.forUser(user.id);
  const { accounts } = await ctx.accountService.list(user);
  const imports = await ctx.vault.imports(user.id);
  const { merged } = await ctx.vault.mergedEntries(user.id);
  const ev = await ctx.findingsService.evaluate(user, now);
  const tasks = await ctx.findings.tasks(user.id);
  const channels = await ctx.notifications.forUser(user.id);
  const history = await ctx.weekService.history(user, 730, now);
  const breaches = await ctx.identities.breachesForUser(user.id);
  const membership = await ctx.householdService.membershipOf(user.id);
  return {
    format: 'hirz-export-v1',
    exportedAt: new Date(now).toISOString(),
    user: toApiUser(user),
    // Own membership only — never other members' data (ADR 0019).
    household: membership
      ? {
          name: membership.household.name,
          role: membership.me.role,
          shareDetails: membership.me.shareDetails,
          joinedAt: membership.me.joinedAt,
        }
      : null,
    identities: await Promise.all(
      identities.map(async (i) => ({
        id: i.id,
        type: i.type,
        value: await ctx.decryptFor(user, i.valueEnc, identityAad(i.id)),
        label: i.label,
        monitor: i.monitor,
        createdAt: i.createdAt,
      })),
    ),
    breaches: breaches.map(({ link, breach }) => ({
      identityId: link.identityId,
      breach: breach.name,
      title: breach.title,
      domain: breach.domain,
      breachDate: breach.breachDate,
      status: link.status,
      firstSeen: link.firstSeen,
      history: link.history,
    })),
    infostealerHits: await listHits(ctx, user),
    accounts,
    securityKeys: await listSecurityKeys(ctx, user),
    oidcLinks: await ctx.oidc.export(user.id),
    legacy: await ctx.legacy.export(user),
    apiTokens: await ctx.apiTokens.list(user.id),
    assistSessions: await exportAssist(ctx, user.id),
    recoveryDrills: await ctx.drillService.list(user, now),
    domains: (await ctx.domains.list(user.id)).domains,
    devices: (await ctx.devices.list(user.id, now)).devices,
    connectedAppReviews: await ctx.connectedApps.export(user.id),
    brokerRequests: await ctx.brokers.export(user.id),
    handleHits: await ctx.handles.export(user.id),
    programs: await ctx.programs.export(user.id),
    achievements: await ctx.achievements.export(user.id),
    achievementsEnabled: achievementsEnabled(user),
    profileOverrides: profileOverrides(user),
    imports: imports.map((i) => ({
      id: i.id,
      sourceType: i.sourceType,
      via: i.via,
      importedAt: i.importedAt,
      entryCount: i.entryCount,
      summary: i.summaryJson,
    })),
    // Derived facts only: the server never had the passwords.
    vaultEntries: merged.map(({ userId: _u, householdReuseTag: _h, ...e }) => e),
    findings: ctx.findingsService.present(ev, ev.rows),
    tasks: tasks.map(({ userId: _u, ...t }) => t),
    checklist: ev.checklist,
    scoreHistory: history.points,
    notificationChannels: await Promise.all(
      channels.map(async (c) => {
        const config = await ctx.notify.open(user, c);
        const { token: _t, secret: _s, ...visible } = config as Record<string, unknown>;
        return {
          id: c.id,
          name: c.name,
          type: c.type,
          minSeverity: c.minSeverity,
          detail: c.detail,
          enabled: c.enabled,
          config: visible,
        };
      }),
    ),
  };
}
