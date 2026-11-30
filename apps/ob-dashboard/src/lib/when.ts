// OS-315: a stored ISO time as a person reads it: how far off it is, then the local clock time ("in 12 min, 11:00",
// "3 h ago, Mon 09:00"). The page puts the ISO itself in the element's title.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** "just now", "in 12 min", "3 h ago", "in 2 d". Pure. */
export function relativeText(iso: string, now: Date): string {
  const diff = Date.parse(iso) - now.getTime();
  const abs = Math.abs(diff);
  if (abs < MIN) return "just now";
  const n = abs < HOUR ? `${Math.round(abs / MIN)} min` : abs < DAY ? `${Math.round(abs / HOUR)} h` : `${Math.round(abs / DAY)} d`;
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

/** Both: "in 12 min, 11:00". */
export function whenText(iso: string, now: Date = new Date()): string {
  return `${relativeText(iso, now)}, ${localText(iso, now)}`;
}
