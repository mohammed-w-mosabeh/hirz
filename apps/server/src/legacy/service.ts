import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { resources } from '@hirz/i18n';
import { newId, type HirzDb } from '@hirz/db';
import {
  HirzError,
  LEGACY_DEFAULT_DAYS,
  LEGACY_MAX_CONTACTS,
  LEGACY_WARNING_DAYS,
  type LegacyBlocker,
  type LegacyState,
  type Locale,
} from '@hirz/shared';
import { JobError, type JobHandler, type Schedule } from '../jobs/worker.ts';
import type { JobQueue } from '../jobs/queue.ts';
import type { NotifyRefs } from '../notify/service.ts';
import type { UserRow } from '../repos/users.ts';
import { legacyKitEmail, type KitData } from './kit.ts';

export const JOB_LEGACY = 'legacy-inactivity';
export const JOB_LEGACY_RELEASE = 'legacy-release';
const DAY = 86_400_000;
/** Minimum gap between two warnings, and between the last warning and release (ADR 0039). */
export const LEGACY_GAP_MS = 20 * 3_600_000;
const CODE_TTL_MS = 7 * DAY;
const CODE_ATTEMPTS = 5;
/** Crockford-ish alphabet: no 0/O, 1/I/L, so a code read aloud survives. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

type User = Pick<UserRow, 'id' | 'dekWrapped'>;
type Aad = { table: string; column: string; rowId: string };
export const legacyEmailAad = (id: string): Aad => ({
  table: 'legacy_contacts',
  column: 'email_enc',
  rowId: id,
});
export const legacyNoteAad = (userId: string): Aad => ({
  table: 'legacy_settings',
  column: 'note_enc',
  rowId: userId,
});

const hashCode = (code: string) =>
  createHash('sha256')
    .update(code.toUpperCase().replace(/[^A-Z0-9]/g, ''))
    .digest('hex');

export interface LegacyDeps {
  h: HirzDb;
  queue: JobQueue;
  users: { byId(id: string): Promise<UserRow | undefined> };
  /** Why email can't go out (demo / smtp / email provider off), or null. */
  emailBlocker(): Promise<'demo' | 'smtp' | 'email_provider' | null>;
  sendEmail(to: string, subject: string, text: string): Promise<void>;
  enabledChannels(userId: string): Promise<number>;
  notify(
    userId: string,
    event: 'legacy_warning' | 'legacy_released',
    refs: NotifyRefs,
    key: string,
  ): Promise<number>;
  kitData(user: UserRow, now: number): Promise<Pick<KitData, 'accounts' | 'keys' | 'identities' | 'drills'>>;
  audit(action: string, actor: string | null, target: string, meta?: Record<string, unknown>): Promise<void>;
  encryptFor(user: User, value: string, aad: Aad): Promise<Buffer>;
  decryptFor(user: User, blob: Uint8Array, aad: Aad): Promise<string>;
}

/** Digital legacy / emergency access: a dead man's switch that emails the kit (PLAN §2.12, ADR 0039). */
export class LegacyService {
  private readonly d: LegacyDeps;
  constructor(deps: LegacyDeps) {
    this.d = deps;
  }
  private get s() {
    return this.d.h.t.legacySettings;
  }
  private get c() {
    return this.d.h.t.legacyContacts;
  }

  private async settings(userId: string) {
    const [row] = await this.d.h.db.select().from(this.s).where(eq(this.s.userId, userId));
    return row;
  }

  private async contactRows(userId: string) {
    return this.d.h.db.select().from(this.c).where(eq(this.c.userId, userId)).orderBy(this.c.createdAt);
  }

  private async contact(userId: string, id: string) {
    const [row] = await this.d.h.db
      .select()
      .from(this.c)
      .where(and(eq(this.c.userId, userId), eq(this.c.id, id)));
    if (!row) throw new HirzError('not_found');
    return row;
  }

  async blockers(userId: string): Promise<LegacyBlocker[]> {
    const out: LegacyBlocker[] = [];
    const mail = await this.d.emailBlocker();
    if (mail) out.push(mail);
    if (!(await this.contactRows(userId)).some((c) => c.verifiedAt !== null)) out.push('no_verified_contact');
    if ((await this.d.enabledChannels(userId)) === 0) out.push('no_channel');
    return out;
  }

  async state(user: UserRow, now = Date.now()): Promise<LegacyState> {
    const row = await this.settings(user.id);
    const days = row?.inactivityDays ?? LEGACY_DEFAULT_DAYS;
    const last = user.lastActiveAt ?? user.createdAt;
    const releaseAt = last + days * DAY;
    const sent = row?.warnings?.cycle === last ? row.warnings.sent : [];
    const contacts = await this.contactRows(user.id);
    return {
      enabled: row?.enabled ?? false,
      inactivityDays: days,
      note: row?.noteEnc ? await this.d.decryptFor(user, row.noteEnc, legacyNoteAad(user.id)) : '',
      releasedAt: row?.releasedAt ?? null,
      blockers: await this.blockers(user.id),
      lastActiveAt: last,
      warnAt: LEGACY_WARNING_DAYS.map((w) => ({
        days: w,
        at: releaseAt - w * DAY,
        sentAt: sent.find((x) => x.stage === w)?.at ?? null,
      })),
      releaseAt,
      contacts: await Promise.all(
        contacts.map(async (c) => ({
          id: c.id,
          name: c.name,
          email: await this.d.decryptFor(user, c.emailEnc, legacyEmailAad(c.id)),
          locale: c.locale as Locale,
          verifiedAt: c.verifiedAt,
          codePending: c.verifiedAt === null && !!c.codeHash && (c.codeExpiresAt ?? 0) > now,
          createdAt: c.createdAt,
        })),
      ),
    };
  }

  /** Change settings. Turning it on needs every blocker cleared; turning it on after a release re-arms it. */
  async update(
    user: UserRow,
    patch: { enabled?: boolean; inactivityDays?: number; note?: string },
    now = Date.now(),
  ): Promise<void> {
    const row = await this.settings(user.id);
    if (patch.enabled) {
      const blockers = await this.blockers(user.id);
      if (blockers.length) throw new HirzError('conflict', `legacy blocked: ${blockers.join(',')}`);
    }
    const rearm = patch.enabled === true && !!row?.releasedAt;
    const next = {
      enabled: patch.enabled ?? row?.enabled ?? false,
      inactivityDays: patch.inactivityDays ?? row?.inactivityDays ?? LEGACY_DEFAULT_DAYS,
      noteEnc:
        patch.note === undefined
          ? (row?.noteEnc ?? null)
          : patch.note.trim()
            ? await this.d.encryptFor(user, patch.note.trim(), legacyNoteAad(user.id))
            : null,
      // A new period or a re-arm starts a fresh warning cycle.
      warnings:
        rearm || patch.inactivityDays !== undefined || patch.enabled === false
          ? null
          : (row?.warnings ?? null),
      releasedAt: rearm ? null : (row?.releasedAt ?? null),
      updatedAt: now,
    };
    if (row) await this.d.h.db.update(this.s).set(next).where(eq(this.s.userId, user.id));
    else await this.d.h.db.insert(this.s).values({ userId: user.id, ...next });
    await this.d.audit(rearm ? 'legacy.rearmed' : 'legacy.updated', user.id, user.id, {
      enabled: next.enabled,
      inactivityDays: next.inactivityDays,
      note: next.noteEnc !== null,
    });
  }

  async addContact(
    user: UserRow,
    input: { name: string; email: string; locale: Locale },
    now = Date.now(),
  ): Promise<{ id: string; emailed: boolean }> {
    if ((await this.contactRows(user.id)).length >= LEGACY_MAX_CONTACTS)
      throw new HirzError('conflict', 'too many contacts');
    const id = newId('lgc');
    await this.d.h.db.insert(this.c).values({
      id,
      userId: user.id,
      name: input.name.trim(),
      emailEnc: await this.d.encryptFor(user, input.email.trim(), legacyEmailAad(id)),
      locale: input.locale,
      verifiedAt: null,
      codeHash: null,
      codeExpiresAt: null,
      codeAttempts: 0,
      createdAt: now,
    });
    await this.d.audit('legacy.contact_added', user.id, id);
    return {
      id,
      emailed: await this.sendCode(user, id, now).then(
        () => true,
        () => false,
      ),
    };
  }

  /** Email the contact an explanation and a fresh code (the previous one stops working). */
  async sendCode(user: UserRow, id: string, now = Date.now()): Promise<void> {
    const c = await this.contact(user.id, id);
    if (c.verifiedAt !== null) throw new HirzError('conflict', 'already verified');
    const blocker = await this.d.emailBlocker();
    if (blocker) throw new HirzError('conflict', `email unavailable: ${blocker}`);
    const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    const t = (resources[c.locale as Locale] ?? resources.en).translation.legacy.codeEmail as {
      subject: string;
      body: string;
    };
    const vars: Record<string, string> = {
      owner: user.displayName.replace(/[\r\n]+/g, ' ').slice(0, 80),
      name: c.name.replace(/[\r\n]+/g, ' ').slice(0, 100),
      code: `${code.slice(0, 4)}-${code.slice(4)}`,
    };
    const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
    try {
      await this.d.sendEmail(
        await this.d.decryptFor(user, c.emailEnc, legacyEmailAad(c.id)),
        fill(t.subject),
        `${fill(t.body)}\n`,
      );
    } catch (e) {
      throw new HirzError('upstream_failed', e instanceof JobError ? e.code : 'email failed');
    }
    await this.d.h.db
      .update(this.c)
      .set({ codeHash: hashCode(code), codeExpiresAt: now + CODE_TTL_MS, codeAttempts: 0 })
      .where(eq(this.c.id, c.id));
    await this.d.audit('legacy.code_sent', user.id, c.id);
  }

  /** Check the code the contact read back to the owner. 5 attempts per code, 7 days. */
  async verify(user: UserRow, id: string, code: string, now = Date.now()): Promise<boolean> {
    const c = await this.contact(user.id, id);
    if (c.verifiedAt !== null) return true;
    if (!c.codeHash || (c.codeExpiresAt ?? 0) <= now || c.codeAttempts >= CODE_ATTEMPTS)
      throw new HirzError('challenge_expired');
    const ok = timingSafeEqual(Buffer.from(hashCode(code), 'hex'), Buffer.from(c.codeHash, 'hex'));
    await this.d.h.db
      .update(this.c)
      .set(
        ok
          ? { verifiedAt: now, codeHash: null, codeExpiresAt: null, codeAttempts: 0 }
          : { codeAttempts: c.codeAttempts + 1 },
      )
      .where(eq(this.c.id, c.id));
    await this.d.audit(ok ? 'legacy.contact_verified' : 'legacy.verify_failed', user.id, c.id);
    return ok;
  }

  /** Remove a contact; without a verified contact left, legacy turns itself off. */
  async removeContact(user: UserRow, id: string, now = Date.now()): Promise<void> {
    const c = await this.contact(user.id, id);
    await this.d.h.db.delete(this.c).where(eq(this.c.id, c.id));
    await this.d.audit('legacy.contact_removed', user.id, c.id);
    const left = (await this.contactRows(user.id)).some((x) => x.verifiedAt !== null);
    const row = await this.settings(user.id);
    if (!left && row?.enabled && !row.releasedAt) await this.update(user, { enabled: false }, now);
  }

  async export(user: UserRow) {
    const row = await this.settings(user.id);
    return {
      enabled: row?.enabled ?? false,
      inactivityDays: row?.inactivityDays ?? LEGACY_DEFAULT_DAYS,
      note: row?.noteEnc ? await this.d.decryptFor(user, row.noteEnc, legacyNoteAad(user.id)) : '',
      releasedAt: row?.releasedAt ?? null,
      contacts: await Promise.all(
        (await this.contactRows(user.id)).map(async (c) => ({
          name: c.name,
          email: await this.d.decryptFor(user, c.emailEnc, legacyEmailAad(c.id)),
          locale: c.locale,
          verifiedAt: c.verifiedAt,
          createdAt: c.createdAt,
        })),
      ),
    };
  }

  /**
   * One step of the switch for one user: send the next due warning, or release once all three went out
   * and the last is at least LEGACY_GAP_MS old. Returns what happened (tests).
   */
  async step(userId: string, now = Date.now()): Promise<'idle' | 'warned' | 'released'> {
    const row = await this.settings(userId);
    if (!row?.enabled || row.releasedAt) return 'idle';
    const user = await this.d.users.byId(userId);
    if (!user) return 'idle';
    const last = user.lastActiveAt ?? user.createdAt;
    const releaseAt = last + row.inactivityDays * DAY;
    const sent = row.warnings?.cycle === last ? [...row.warnings.sent] : [];
    const prev = sent.at(-1);
    if (prev && now - prev.at < LEGACY_GAP_MS) return 'idle';

    const next = LEGACY_WARNING_DAYS.find((w) => !sent.some((x) => x.stage === w));
    if (next !== undefined) {
      if (now < releaseAt - next * DAY) return 'idle';
      // If Hirz was down, the remaining warnings still come first, one per gap.
      const remaining = LEGACY_WARNING_DAYS.filter((w) => w <= next).length;
      const earliest = Math.max(releaseAt, now + remaining * LEGACY_GAP_MS);
      const days = Math.max(1, Math.ceil((earliest - now) / DAY));
      const queued = await this.d.notify(
        userId,
        'legacy_warning',
        { legacy: { days } },
        `legacy:${userId}:${last}:${next}`,
      );
      // Not counted as sent unless it reached at least one channel's queue.
      if (queued === 0) return 'idle';
      sent.push({ stage: next, at: now });
      await this.d.h.db
        .update(this.s)
        .set({ warnings: { cycle: last, sent } })
        .where(eq(this.s.userId, userId));
      await this.d.audit('legacy.warning_sent', null, userId, { days: next });
      return 'warned';
    }

    if (now < releaseAt) return 'idle';
    await this.d.h.db.update(this.s).set({ releasedAt: now }).where(eq(this.s.userId, userId));
    const contacts = (await this.contactRows(userId)).filter((c) => c.verifiedAt !== null);
    for (const c of contacts)
      await this.d.queue.enqueue(
        JOB_LEGACY_RELEASE,
        { userId, contactId: c.id, cycle: last },
        { dedupeKey: `${JOB_LEGACY_RELEASE}:${c.id}:${last}`, maxAttempts: 10 },
      );
    await this.d.notify(userId, 'legacy_released', {}, `legacy-released:${userId}:${last}`);
    await this.d.audit('legacy.released', null, userId, { contacts: contacts.length });
    return 'released';
  }

  readonly handlers: Record<string, JobHandler> = {
    [JOB_LEGACY]: async () => {
      const rows = await this.d.h.db
        .select({ userId: this.s.userId })
        .from(this.s)
        .where(eq(this.s.enabled, true));
      for (const { userId } of rows) await this.step(userId);
    },
    [JOB_LEGACY_RELEASE]: async (job) => {
      const { userId, contactId } = job.payload as { userId?: unknown; contactId?: unknown };
      if (typeof userId !== 'string' || typeof contactId !== 'string')
        throw new JobError('bad_payload', { permanent: true });
      const user = await this.d.users.byId(userId);
      const row = await this.settings(userId);
      if (!user || !row?.releasedAt) return; // re-armed or deleted meanwhile
      const [c] = await this.d.h.db
        .select()
        .from(this.c)
        .where(and(eq(this.c.userId, userId), eq(this.c.id, contactId)));
      if (!c || c.verifiedAt === null) return;
      const now = Date.now();
      const mail = legacyKitEmail(
        {
          owner: user.displayName,
          inactivityDays: row.inactivityDays,
          lastActiveAt: user.lastActiveAt ?? user.createdAt,
          note: row.noteEnc ? await this.d.decryptFor(user, row.noteEnc, legacyNoteAad(user.id)) : '',
          ...(await this.d.kitData(user, now)),
        },
        c.locale as Locale,
      );
      await this.d.sendEmail(
        await this.d.decryptFor(user, c.emailEnc, legacyEmailAad(c.id)),
        mail.subject,
        mail.text,
      );
      await this.d.audit('legacy.kit_sent', null, c.id);
    },
  };

  /** Daily at 03:00 UTC (PLAN §11). */
  readonly schedules: Schedule[] = [
    async (now) => [
      {
        kind: JOB_LEGACY,
        payload: {},
        dedupeKey: `${JOB_LEGACY}:${new Date(now).toISOString().slice(0, 10)}`,
        runAt: Math.floor(now / DAY) * DAY + 3 * 3_600_000,
      },
    ],
  ];
}
