import { projectUsageDay } from "./usage-day";
import { indexUsageDay } from "./usage-views";

const DAY_MS = 86_400_000;
const JOHANNESBURG_OFFSET_MS = 2 * 60 * 60 * 1000;
const EARLIEST_OBSERVATION_MS = Date.UTC(2000, 0, 8) - JOHANNESBURG_OFFSET_MS;
const END_OF_SUPPORTED_DATES_MS = Date.UTC(2100, 0, 1) - JOHANNESBURG_OFFSET_MS;

/** Project seven complete Johannesburg calendar days and today's usage before the cutoff. */
export function projectUsageWindow(
  observedAtMs: number,
  allocations: Parameters<typeof projectUsageDay>[1],
  rates: Parameters<typeof projectUsageDay>[2],
) {
  if (!Number.isSafeInteger(observedAtMs) || observedAtMs < EARLIEST_OBSERVATION_MS
    || observedAtMs >= END_OF_SUPPORTED_DATES_MS) {
    throw new RangeError("Invalid usage window observation");
  }

  const localMidnightMs = Math.floor((observedAtMs + JOHANNESBURG_OFFSET_MS) / DAY_MS) * DAY_MS;
  const todayDate = new Date(localMidnightMs).toISOString().slice(0, 10);
  const completeDays = Array.from({ length: 7 }, (_, offset) => {
    const date = new Date(localMidnightMs - (7 - offset) * DAY_MS).toISOString().slice(0, 10);
    const day = projectUsageDay(date, allocations, rates);
    return { startMs: day.startMs, endExclusiveMs: day.endMs, index: indexUsageDay(day) };
  });
  const beforeCutoff = allocations.filter(({ request }) => request.timestampMs < observedAtMs);
  const day = projectUsageDay(todayDate, beforeCutoff, rates);
  return {
    timeZone: "Africa/Johannesburg" as const,
    observedAtMs,
    coverage: "partial" as const,
    completeDays,
    today: { startMs: day.startMs, endExclusiveMs: observedAtMs, index: indexUsageDay(day) },
  };
}
