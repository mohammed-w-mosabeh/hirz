import { createHash } from 'node:crypto';
import { blindIndex, generateKey, wrapKey } from '@hirz/crypto';
import { newId } from '@hirz/db';
import { score } from '@hirz/scoring';
import type { DerivedEntry } from '@hirz/shared';
import type { AppContext } from '../context.ts';
import type { CatalogBreach } from '../breaches/parse.ts';
import { addDays, localDate } from '../findings/time.ts';
import { identityAad } from '../repos/identities.ts';
import { META } from '../repos/meta.ts';

/**
 * Demo mode (PLAN §2.12 / Phase 1 step 9, ADR 0018): wipe and seed a fictional user. Everything here is
 * made up: example domains, invented breaches, synthetic derived facts (no passwords exist at all).
 */

export const DEMO_HANDLE = 'demo';
export const META_DEMO_SEEDED = 'demo.seeded_at';
const DAY = 86_400_000;

/** Stable fake 96-bit tags (base64url of 16 bytes), the shape the import API expects. */
const tag = (s: string) =>
  createHash('sha256').update(`demo:${s}`).digest().subarray(0, 16).toString('base64url');

const BREACHES: CatalogBreach[] = [
  {
    provider: 'hibp',
    providerKey: 'DemoShop',
    name: 'DemoShop',
    title: 'DemoShop (fictional)',
    domain: 'demoshop.example',
    breachDate: '2026-09-14',
    addedDate: Date.UTC(2026, 9, 2),
    modifiedDate: Date.UTC(2026, 9, 2),
    pwnCount: 1_250_000,
    dataClasses: ['Email addresses', 'Passwords', 'Phone numbers'],
    flags: { verified: true },
    description: 'A fictional breach used by the Hirz demo.',
  },
  {
    provider: 'hibp',
    providerKey: 'ForumHub',
    name: 'ForumHub',
    title: 'ForumHub (fictional)',
    domain: 'forumhub.example',
    breachDate: '2024-03-01',
    addedDate: Date.UTC(2024, 4, 10),
    modifiedDate: Date.UTC(2024, 4, 10),
    pwnCount: 310_000,
    dataClasses: ['Email addresses', 'Usernames', 'Physical addresses'],
    flags: { verified: true },
    description: 'A fictional breach used by the Hirz demo.',
  },
];

const entry = (domain: string, over: Partial<DerivedEntry> = {}): DerivedEntry => ({
  domain,
  usernameBidx: tag(`user:${domain}`),
  strength: 4,
  crackBucket: 'centuries',
  lengthBucket: '16to19',
  pwnedCount: 0,
  reuseGroup: tag(`pw:${domain}`),
  urlInsecure: false,
  hasTotp: false,
  hasPasskey: false,
  pwModifiedAt: Date.UTC(2025, 5, 1),
  ...over,
});

/** Remove all user data (users cascade; owner-based rows explicitly), demo breaches and jobs. */
export async function wipe(ctx: AppContext): Promise<void> {
  const { h } = ctx;
  const t = h.t;
  // Jobs stay: a reset can run inside a job, and job payloads only hold ids that no longer resolve.
  for (const table of [
    t.findings,
    t.notificationChannels,
    t.scoreSnapshots,
    t.identityBreaches,
    t.breaches,
    t.households, // members and invites cascade
  ])
    await h.db.delete(table);
  await h.db.delete(t.users);
}

export async function seedDemo(ctx: AppContext, now = Date.now()): Promise<string> {
  await wipe(ctx);
  const id = newId('usr');
  await ctx.users.insert({
    id,
    handle: DEMO_HANDLE,
    displayName: 'Demo',
    role: 'admin',
    locale: 'en',
    timezone: 'UTC',
    theme: 'system',
    numerals: 'latn',
    threatProfile: 'everyday',
    dekWrapped: Buffer.from(await wrapKey(ctx.keys.kek, await generateKey(), { table: 'users', rowId: id })),
    csSalt: null,
    csMode: 'passphrase',
    settingsJson: {},
    createdAt: now - 70 * DAY,
    lastActiveAt: now,
  });
  const user = (await ctx.users.byId(id))!;
  await ctx.meta.set(META.keyBackupConfirmedAt, String(now - 70 * DAY));
  await ctx.meta.set(META.setupComplete, 'true');
  await ctx.meta.set(META.providersReviewed, String(now - 70 * DAY));

  // Identities: one email (monitored), one phone (for the SMS report).
  const addIdentity = async (type: 'email' | 'phone', value: string, label: string) => {
    const iid = newId('idn');
    await ctx.identities.insert({
      id: iid,
      userId: id,
      type,
      valueEnc: await ctx.encryptFor(user, value, identityAad(iid)),
      valueBidx: await blindIndex(ctx.keys.bidx, `identity.${type}:${id}`, value),
      label,
      storage: 'server',
      monitor: type === 'email',
      lastCheckedAt: type === 'email' ? now - DAY : null,
      lastCheckProvider: type === 'email' ? 'xposedornot' : null,
      lastCheckError: null,
      stealerCheckedAt: null,
      stealerCheckProvider: null,
      stealerCheckError: null,
      verifiedAt: null,
      createdAt: now - 70 * DAY,
    });
    return iid;
  };
  const email = await addIdentity('email', 'sam.demo@example.com', 'Personal');
  const phone = await addIdentity('phone', '+15550100123', 'Mobile');

  // Breach catalog (fictional) and the email's breaches.
  await ctx.breaches.upsertCatalog(BREACHES, now - 30 * DAY);
  const ids = await ctx.breaches.resolveNames(['ForumHub', 'DemoShop'], 'hibp', now);
  await ctx.identities.linkBreaches(email, ids, 'xposedornot', now - 20 * DAY);

  // A vault import: derived facts only.
  await ctx.vault.createImport(
    id,
    {
      sourceType: 'bitwarden',
      via: 'web',
      skipped: 0,
      entries: [
        entry('gmail.com', { hasTotp: true }),
        entry('bitwarden.com', { hasPasskey: true }),
        entry('demoshop.example', {
          strength: 1,
          crackBucket: 'minutes',
          lengthBucket: '8to11',
          pwnedCount: 2_314,
          reuseGroup: tag('pw:shared'),
        }),
        entry('forumhub.example', { strength: 2, crackBucket: 'days', reuseGroup: tag('pw:shared') }),
        entry('news.example', { reuseGroup: tag('pw:shared'), urlInsecure: true }),
        entry('github.com', { hasTotp: true, pwModifiedAt: Date.UTC(2021, 1, 1) }),
        entry('mybank.example', { strength: 3, crackBucket: 'years' }),
        entry('cloudbox.example', {
          strength: 0,
          crackBucket: 'instant',
          lengthBucket: 'lt8',
          pwnedCount: 98_000,
        }),
      ],
    },
    now - 3 * DAY,
  );
  await ctx.accountService.syncFromVault(id, now - 3 * DAY);

  // Shape a few accounts like a real person would have.
  const accounts = new Map((await ctx.accounts.forUser(id)).map((a) => [a.domain, a]));
  const edit = async (domain: string, patch: Parameters<AppContext['accounts']['update']>[1]) => {
    const a = accounts.get(domain);
    if (a) await ctx.accounts.update(a.id, { ...patch, edited: true, updatedAt: now - 2 * DAY });
  };
  await edit('gmail.com', {
    twofaMethods: ['sms', 'totp'],
    smsFallback: true,
    twofaPhoneId: phone,
    recovery: { emailIdentityId: null, phoneIdentityId: phone, codesStored: false, verified: true },
  });
  await edit('mybank.example', {
    tier: 'critical',
    tierSource: 'user',
    twofaMethods: ['sms'],
    twofaPhoneId: phone,
    label: 'My Bank',
  });
  await edit('bitwarden.com', {
    recovery: { emailIdentityId: email, phoneIdentityId: null, codesStored: true, verified: true },
    lastReviewedAt: now - 10 * DAY,
  });

  // Checklist answers.
  for (const k of ['router_password', 'phone_lock', 'os_updates', 'browser_updated', 'backups'])
    await ctx.checklist.set(id, k, 'done', now - 15 * DAY);
  await ctx.checklist.set(id, 'credit_freeze', 'na', now - 15 * DAY);

  // Current findings, then a "service you use was breached" event on the shop.
  await ctx.findingsService.evaluate(user, now);
  const shop = accounts.get('demoshop.example');
  if (shop) {
    const [b] = await ctx.breaches.resolveNames(['DemoShop'], 'hibp', now);
    await ctx.findingsService.recordServiceBreached(
      [{ userId: id, accountId: shop.id, breachId: b! }],
      [{ id: b!, name: 'DemoShop', domain: 'demoshop.example', flags: {} }],
      now - 5 * DAY,
    );
  }

  // History: ten weeks of fixed findings and completed tasks, and a rising score.
  const today = localDate(now, 'UTC');
  for (let w = 1; w <= 10; w++) {
    for (let k = 0; k < 1 + (w % 3); k++) {
      const at = now - w * 7 * DAY + k * DAY;
      const fid = newId('fnd');
      await ctx.findings.insert([
        {
          id: fid,
          ownerType: 'user',
          ownerId: id,
          pillar: 'passwords',
          kind: 'pw_weak',
          severity: 600,
          tier: 'normal',
          subjectType: 'entry',
          subjectId: `demo-history-${w}-${k}`,
          detailsJson: {},
          status: 'resolved',
          resolvedBy: 'user',
          factsAt: 0,
          firstSeen: at - 14 * DAY,
          lastSeen: at,
          resolvedAt: at,
          snoozedUntil: null,
        },
      ]);
      await ctx.findings.insertTasks([
        {
          id: newId('tsk'),
          userId: id,
          findingId: fid,
          kind: 'pw_weak',
          effortMinutes: 5,
          riskReduction: 150,
          weekStart: addDays(today, -7 * w),
          rolledOver: false,
          status: 'done',
          completedAt: at,
          createdAt: at - DAY,
        },
      ]);
    }
  }
  const current = (await ctx.findingsService.evaluate(user, now)).input;
  const total = score(current).total ?? 50;
  for (let d = 70; d >= 1; d--) {
    await ctx.findings.upsertSnapshot({
      id: newId('scs'),
      ownerType: 'user',
      ownerId: id,
      date: addDays(today, -d),
      total: Math.round(Math.max(10, total - d * 0.35 - 3 * Math.sin(d / 5)) * 100),
      coverage: 70,
      pillarsJson: {},
      createdAt: now - d * DAY,
    });
  }
  await ctx.weekService.week(user, now);
  await ctx.meta.set(META_DEMO_SEEDED, String(now));
  return id;
}

/** Seed on first boot and when the last seed is older than a day (nightly reset). */
export async function ensureDemo(ctx: AppContext, now = Date.now()): Promise<boolean> {
  const at = Number((await ctx.meta.get(META_DEMO_SEEDED)) ?? 0);
  if (now - at < DAY && (await ctx.users.firstAdmin())) return false;
  await seedDemo(ctx, now);
  return true;
}
