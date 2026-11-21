/**
 * Dates and times, in one set of formats for the whole app: `date` ("19 Nov 2026"), `dateTime`
 * ("19 Nov 2026, 12:25"), `long` ("19 November 2026", for prose such as a methods paragraph),
 * `time` ("12:25") and `relative` ("5 minutes ago" within a day, the date after), in the
 * interface language's locale (`FORMAT_LOCALES`: en-GB, it-IT). Use these instead of ad hoc
 * `Intl` or `formatDate` options.
 */
import { type IntlShape, useIntl } from "react-intl";

export type DateTimeMode = "date" | "dateTime" | "long" | "time" | "relative";

const DAY = 24 * 60 * 60 * 1000;

const OPTIONS = {
  date: { dateStyle: "medium" },
  dateTime: { dateStyle: "medium", timeStyle: "short" },
  long: { dateStyle: "long" },
  time: { timeStyle: "short" },
  full: { dateStyle: "long", timeStyle: "short" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

/** The relative unit and value of a past or future instant within a day of `now`. */
function relative(ms: number): { value: number; unit: Intl.RelativeTimeFormatUnit } {
  const minutes = Math.round(ms / 60_000);
  if (Math.abs(minutes) < 60) return { value: minutes, unit: "minute" };
  return { value: Math.round(minutes / 60), unit: "hour" };
}

/** `value` as text in one of the app's formats. */
export function formatDateTime(
  intl: IntlShape,
  value: string | number | Date,
  mode: DateTimeMode = "dateTime",
  now: number = Date.now(),
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (mode === "relative") {
    const ms = date.getTime() - now;
    if (Math.abs(ms) >= DAY) return intl.formatDate(date, OPTIONS.date);
    const { value: amount, unit } = relative(ms);
    return intl.formatRelativeTime(amount, unit, { numeric: "auto" });
  }
  return intl.formatDate(date, OPTIONS[mode]);
}

/**
 * A date or time in a `<time>` element that never wraps, with the full date and time as its
 * tooltip and its ISO form as `dateTime`.
 */
export function DateTime({
  value,
  mode = "dateTime",
  className,
}: {
  value: string | number | Date;
  mode?: DateTimeMode;
  className?: string;
}) {
  const intl = useIntl();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time
      dateTime={date.toISOString()}
      title={intl.formatDate(date, OPTIONS.full)}
      className={["whitespace-nowrap tabular-nums", className].filter(Boolean).join(" ")}
    >
      {formatDateTime(intl, date, mode)}
    </time>
  );
}
