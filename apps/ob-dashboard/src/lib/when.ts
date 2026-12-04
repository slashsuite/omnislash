// OS-315: a stored ISO time as a person reads it: how far off it is, then the local clock time ("in 12 min, 11:00",
// "3 h ago, Mon 09:00"). The page puts the ISO itself in the element's title.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/**
 * A distance as "12 min", "3 h" or "2 d", rounded, and moved up a unit when the rounding reaches the next one: 59 min
 * 40 s reads "1 h", never "60 min". Pure.
 */
function spanText(abs: number): string {
  const mins = Math.round(abs / MIN);
  if (mins < 60) return `${mins} min`;
  const hours = Math.round(abs / HOUR);
  if (hours < 24) return `${hours} h`;
  return `${Math.round(abs / DAY)} d`;
}

/** "just now", "in 12 min", "3 h ago", "in 2 d". Pure. */
export function relativeText(iso: string, now: Date): string {
  const diff = Date.parse(iso) - now.getTime();
  const abs = Math.abs(diff);
  if (abs < MIN) return "just now";
  const n = spanText(abs);
  return diff > 0 ? `in ${n}` : `${n} ago`;
}

/** The local clock time: "11:00" today, "Mon 09:00" within a week, "27 Nov 09:00" further off, with the year when it differs. */
export function localText(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return time;
  if (Math.abs(at.getTime() - now.getTime()) < 6 * DAY) return `${at.toLocaleDateString("en-GB", { weekday: "short" })} ${time}`;
  const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
  if (at.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  return `${at.toLocaleDateString("en-GB", opts)} ${time}`;
}

/**
 * Both: "in 12 min, 11:00". A time that is due next (`next`) and has passed has not happened yet, so it reads
 * "due now" within the minute and "overdue by 6 d" after it, never "6 d ago". A string that is not a date comes back
 * as it is.
 */
export function whenText(iso: string, now: Date = new Date(), opts: { next?: boolean } = {}): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const late = now.getTime() - at;
  if (opts.next && late >= 0) return `${late < MIN ? "due now" : `overdue by ${spanText(late)}`}, ${localText(iso, now)}`;
  return `${relativeText(iso, now)}, ${localText(iso, now)}`;
}
