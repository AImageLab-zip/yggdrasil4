/**
 * Who uses the instance when (architecture §42): the API counts active accounts per UTC hour;
 * the console averages them per weekday and hour in the viewer's time zone and picks the
 * quietest hours ahead for maintenance. Local calendar arithmetic goes through `Date`, so
 * daylight-saving changes fall where the viewer's clock puts them.
 */

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;

export interface HourCount {
  /** The start of the hour, ISO 8601 (UTC). */
  readonly hour: string;
  readonly users: number;
}

export interface WeeklyPattern {
  /** Average active accounts by weekday (`Date.getDay()`: 0 is Sunday) and local hour. */
  readonly average: readonly (readonly number[])[];
  /** The weeks the averages divide by: from the first hour with data to now, at least 1. */
  readonly weeks: number;
  /** Whether any hour had activity. */
  readonly empty: boolean;
}

/** Average active accounts per local weekday and hour over the weeks `hours` covers. */
export function weeklyPattern(hours: readonly HourCount[], now: Date): WeeklyPattern {
  const sums = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  let first = Number.POSITIVE_INFINITY;
  for (const { hour, users } of hours) {
    const at = new Date(hour);
    const time = at.getTime();
    if (Number.isNaN(time) || users <= 0) continue;
    first = Math.min(first, time);
    const row = sums[at.getDay()];
    if (row) row[at.getHours()] = (row[at.getHours()] ?? 0) + users;
  }
  const empty = first === Number.POSITIVE_INFINITY;
  const weeks = empty ? 1 : Math.max(1, Math.ceil((now.getTime() - first) / WEEK));
  return { average: sums.map((row) => row.map((sum) => sum / weeks)), weeks, empty };
}

/** The average of the slot `at` falls in. */
export function averageAt(pattern: WeeklyPattern, at: Date): number {
  return pattern.average[at.getDay()]?.[at.getHours()] ?? 0;
}

export interface QuietSlot {
  readonly start: Date;
  readonly average: number;
}

/** Whether a local hour is at night (00:00 to 05:59), when maintenance disturbs fewest. */
function isNight(at: Date): boolean {
  return at.getHours() < 6;
}

/**
 * The `count` hours of the next `days` days, from the next full local hour (or from `leadHours`
 * ahead), with the lowest average; of equal ones, the sooner, or with `preferNight` a night hour
 * first. Sorted by time.
 */
export function quietSlots(
  pattern: WeeklyPattern,
  now: Date,
  count = 3,
  days = 7,
  { leadHours = 0, preferNight = false }: { leadHours?: number; preferNight?: boolean } = {},
): QuietSlot[] {
  const next = new Date(now.getTime() + leadHours * HOUR);
  next.setMinutes(0, 0, 0);
  if (next.getTime() <= now.getTime() + leadHours * HOUR) next.setTime(next.getTime() + HOUR);
  const slots: QuietSlot[] = [];
  for (let i = 0; i < days * 24; i++) {
    const start = new Date(next.getTime() + i * HOUR);
    slots.push({ start, average: averageAt(pattern, start) });
  }
  const night = (slot: QuietSlot) => (preferNight && !isNight(slot.start) ? 1 : 0);
  return slots
    .map((slot, index) => ({ slot, index }))
    .sort(
      (a, b) =>
        a.slot.average - b.slot.average || night(a.slot) - night(b.slot) || a.index - b.index,
    )
    .slice(0, count)
    .sort((a, b) => a.index - b.index)
    .map(({ slot }) => slot);
}

/**
 * The weekdays (`Date.getDay()` numbers) in the locale's order: from its first day of the week
 * when the browser knows it, else from Monday.
 */
export function weekdayOrder(locale: string): number[] {
  let first = 1;
  try {
    const info = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const day = (info.getWeekInfo?.() ?? info.weekInfo)?.firstDay;
    // Intl numbers Monday 1 … Sunday 7.
    if (day && day >= 1 && day <= 7) first = day % 7;
  } catch {
    // An unknown locale: Monday.
  }
  return Array.from({ length: 7 }, (_, i) => (first + i) % 7);
}

/** Sequential steps of the heatmap: 0 for no activity, then 1…`steps` of the busiest. */
export function step(value: number, max: number, steps = 5): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(steps, Math.max(1, Math.ceil((value / max) * steps)));
}
