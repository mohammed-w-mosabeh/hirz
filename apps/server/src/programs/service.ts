import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { parse } from 'yaml';
import { z } from 'zod';
import type { HirzDb } from '@hirz/db';
import {
  HirzError,
  PROGRAM_CHECKS,
  PROGRAM_STEP_KINDS,
  type Checklist,
  type Program,
  type ProgramCheck,
} from '@hirz/shared';

const WEEK = 7 * 86_400_000;

const fileSchema = z.object({
  programs: z.array(
    z.object({
      key: z.string().regex(/^[a-z0-9_]{2,40}$/),
      minutes: z.number().int().positive(),
      weeks: z
        .array(
          z
            .array(z.object({ kind: z.enum(PROGRAM_STEP_KINDS), ref: z.string().regex(/^[a-z0-9_]{2,60}$/) }))
            .min(1),
        )
        .min(1)
        .max(12),
    }),
  ),
});

export interface ProgramDef {
  key: string;
  minutes: number;
  steps: { id: string; kind: (typeof PROGRAM_STEP_KINDS)[number]; ref: string; week: number }[];
  weeks: number;
}

export const DEFAULT_PROGRAMS = fileURLToPath(
  new URL('../../../../data/programs/programs.yaml', import.meta.url),
);

/** `data/programs/programs.yaml`, validated against the checklist and the known checks at startup. */
export function loadPrograms(checklistKeys: ReadonlySet<string>, path = DEFAULT_PROGRAMS): ProgramDef[] {
  const r = fileSchema.safeParse(parse(readFileSync(path, 'utf8')));
  if (!r.success) throw new Error(`invalid programs.yaml: ${r.error.issues[0]?.message ?? 'schema'}`);
  const seen = new Set<string>();
  return r.data.programs.map((p) => {
    if (seen.has(p.key)) throw new Error(`duplicate program ${p.key}`);
    seen.add(p.key);
    const steps = p.weeks.flatMap((w, week) => w.map((s) => ({ ...s, id: `${s.kind}:${s.ref}`, week })));
    if (new Set(steps.map((s) => s.id)).size !== steps.length) throw new Error(`duplicate step in ${p.key}`);
    for (const s of steps) {
      if (s.kind === 'checklist' && !checklistKeys.has(s.ref))
        throw new Error(`${p.key}: unknown checklist item ${s.ref}`);
      if (s.kind === 'check' && !(PROGRAM_CHECKS as readonly string[]).includes(s.ref))
        throw new Error(`${p.key}: unknown check ${s.ref}`);
    }
    return { key: p.key, minutes: p.minutes, steps, weeks: p.weeks.length };
  });
}

/** Guided programs (PLAN §2.5, ADR 0035). */
export class ProgramService {
  private readonly d: {
    h: HirzDb;
    defs: ProgramDef[];
    /** The user's checklist as the findings engine sees it (auto-ticks included). */
    checklist: (userId: string, now: number) => Promise<Checklist>;
    checks: (userId: string, now: number) => Promise<Record<ProgramCheck, boolean>>;
    /** A program was just completed (achievements, ADR 0036). */
    onComplete?: (userId: string, key: string, now: number) => Promise<void>;
  };
  constructor(deps: ProgramService['d']) {
    this.d = deps;
  }
  private get t() {
    return this.d.h.t.programEnrollments;
  }

  private def(key: string): ProgramDef {
    const d = this.d.defs.find((p) => p.key === key);
    if (!d) throw new HirzError('not_found');
    return d;
  }

  async list(userId: string, now = Date.now()): Promise<Program[]> {
    const rows = new Map(
      (await this.d.h.db.select().from(this.t).where(eq(this.t.userId, userId))).map((r) => [
        r.programKey,
        r,
      ]),
    );
    const items = new Map((await this.d.checklist(userId, now)).items.map((i) => [i.key, i.state]));
    const checks = await this.d.checks(userId, now);
    const out: Program[] = [];
    for (const def of this.d.defs) {
      const e = rows.get(def.key);
      const currentWeek = e ? Math.min(def.weeks - 1, Math.floor((now - e.startedAt) / WEEK)) : 0;
      const steps = def.steps.map((s) => ({
        id: s.id,
        kind: s.kind,
        ref: s.ref,
        week: s.week,
        done:
          s.kind === 'checklist'
            ? items.get(s.ref) === 'done' || items.get(s.ref) === 'na'
            : s.kind === 'check'
              ? checks[s.ref as ProgramCheck]
              : (e?.manualDone.includes(s.ref) ?? false),
        open: !e || s.week <= currentWeek,
      }));
      let completedAt = e?.completedAt ?? null;
      // Completion is sticky: finishing once earns it even if a step later slips.
      if (e && completedAt === null && steps.every((s) => s.done)) {
        completedAt = now;
        await this.d.h.db
          .update(this.t)
          .set({ completedAt })
          .where(and(eq(this.t.userId, userId), eq(this.t.programKey, def.key)));
        await this.d.onComplete?.(userId, def.key, now);
      }
      out.push({
        key: def.key,
        minutes: def.minutes,
        weeks: def.weeks,
        steps,
        enrollment: e ? { startedAt: e.startedAt, completedAt, currentWeek } : null,
      });
    }
    return out;
  }

  async enroll(userId: string, key: string, now = Date.now()): Promise<void> {
    this.def(key);
    await this.d.h.db
      .insert(this.t)
      .values({ userId, programKey: key, startedAt: now, completedAt: null, manualDone: [] })
      .onConflictDoNothing();
  }

  async leave(userId: string, key: string): Promise<void> {
    this.def(key);
    await this.d.h.db.delete(this.t).where(and(eq(this.t.userId, userId), eq(this.t.programKey, key)));
  }

  async setManual(userId: string, key: string, stepId: string, done: boolean): Promise<void> {
    const def = this.def(key);
    const step = def.steps.find((s) => s.id === stepId);
    if (!step || step.kind !== 'manual') throw new HirzError('not_found');
    const [e] = await this.d.h.db
      .select()
      .from(this.t)
      .where(and(eq(this.t.userId, userId), eq(this.t.programKey, key)));
    if (!e) throw new HirzError('conflict', 'not enrolled');
    const manualDone = done
      ? [...new Set([...e.manualDone, step.ref])]
      : e.manualDone.filter((r) => r !== step.ref);
    await this.d.h.db
      .update(this.t)
      .set({ manualDone })
      .where(and(eq(this.t.userId, userId), eq(this.t.programKey, key)));
  }

  async export(userId: string) {
    const rows = await this.d.h.db.select().from(this.t).where(eq(this.t.userId, userId));
    return rows.map(({ userId: _u, ...r }) => r);
  }
}
