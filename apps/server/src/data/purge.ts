import { and, eq } from 'drizzle-orm';
import type { HirzDb } from '@hirz/db';

/**
 * Delete everything a user created, keeping the login (ADR 0017). Rows owned via `owner_id` have no
 * foreign key and are removed explicitly; the rest cascade from their parents. The audit log stays.
 */
export async function purgeUserData(h: HirzDb, userId: string): Promise<void> {
  const t = h.t;
  await h.db.delete(t.findings).where(and(eq(t.findings.ownerType, 'user'), eq(t.findings.ownerId, userId)));
  await h.db
    .delete(t.notificationChannels)
    .where(and(eq(t.notificationChannels.ownerType, 'user'), eq(t.notificationChannels.ownerId, userId)));
  await h.db
    .delete(t.scoreSnapshots)
    .where(and(eq(t.scoreSnapshots.ownerType, 'user'), eq(t.scoreSnapshots.ownerId, userId)));
  await h.db.delete(t.tasks).where(eq(t.tasks.userId, userId));
  await h.db.delete(t.checklistProgress).where(eq(t.checklistProgress.userId, userId));
  // Only the user's own networks; household networks stay with the household (ADR 0024).
  await h.db.delete(t.networks).where(and(eq(t.networks.ownerType, 'user'), eq(t.networks.ownerId, userId)));
  // Likewise owned domains (ADR 0025) and their lookalike hits, and the user's provider watch hits.
  const own = await h.db
    .select({ id: t.domains.id })
    .from(t.domains)
    .where(and(eq(t.domains.ownerType, 'user'), eq(t.domains.ownerId, userId)));
  for (const d of own)
    await h.db
      .delete(t.lookalikeHits)
      .where(and(eq(t.lookalikeHits.ownerType, 'domain'), eq(t.lookalikeHits.ownerId, d.id)));
  await h.db
    .delete(t.lookalikeHits)
    .where(and(eq(t.lookalikeHits.ownerType, 'user'), eq(t.lookalikeHits.ownerId, userId)));
  await h.db.delete(t.domains).where(and(eq(t.domains.ownerType, 'user'), eq(t.domains.ownerId, userId)));
  await h.db.delete(t.endpoints).where(eq(t.endpoints.userId, userId));
  await h.db.delete(t.appReviews).where(eq(t.appReviews.userId, userId));
  await h.db.delete(t.brokerRequests).where(eq(t.brokerRequests.userId, userId));
  await h.db.delete(t.programEnrollments).where(eq(t.programEnrollments.userId, userId));
  await h.db.delete(t.achievements).where(eq(t.achievements.userId, userId));
  await h.db.delete(t.securityKeys).where(eq(t.securityKeys.userId, userId)); // enrollments cascade
  await h.db.delete(t.accounts).where(eq(t.accounts.userId, userId));
  await h.db.delete(t.vaultImports).where(eq(t.vaultImports.userId, userId)); // entries cascade
  await h.db.delete(t.clientSecretWraps).where(eq(t.clientSecretWraps.userId, userId));
  await h.db.delete(t.identities).where(eq(t.identities.userId, userId)); // breach links cascade
  await h.db
    .update(t.users)
    .set({ csMode: 'none', csSalt: null, settingsJson: {} })
    .where(eq(t.users.id, userId));
}
