/** Local-calendar helpers for weekly plans, history and streaks (ADR 0014). Pure. */

const DAY = 86_400_000;

export function safeTimezone(tz: string): string {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

/** `YYYY-MM-DD` of an instant in a timezone. */
export function localDate(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTimezone(tz),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ms);
}

const toUtc = (date: string) => Date.parse(`${date}T00:00:00Z`);
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (date: string, days: number) => fromUtc(toUtc(date) + days * DAY);

/** Monday of the week containing `date` (ISO weeks). */
export function weekStartOf(date: string): string {
  const dow = (new Date(toUtc(date)).getUTCDay() + 6) % 7; // Mon = 0
  return addDays(date, -dow);
}

/** Consecutive weeks with ≥ 1 completion, back from this week (or last week if none yet this week). */
export function streakWeeks(completions: readonly number[], now: number, tz: string): number {
  const weeks = new Set(completions.map((c) => weekStartOf(localDate(c, tz))));
  let week = weekStartOf(localDate(now, tz));
  if (!weeks.has(week)) week = addDays(week, -7);
  let n = 0;
  while (weeks.has(week)) {
    n++;
    week = addDays(week, -7);
  }
  return n;
}

/** Counts per local day for the last `days` days, oldest first (zeros included). */
export function dailyCounts(
  events: readonly number[],
  now: number,
  tz: string,
  days: number,
): { date: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const e of events) {
    const d = localDate(e, tz);
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  const today = localDate(now, tz);
  return Array.from({ length: days }, (_, i) => {
    const date = addDays(today, i - days + 1);
    return { date, count: counts.get(date) ?? 0 };
  });
}
