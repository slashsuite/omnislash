import { expect, test } from "bun:test";
import { localText, relativeText, whenText } from "./when.ts";

const now = new Date("2026-11-30T12:00:00.000Z");

test("relative text reads past and future in minutes, hours and days", () => {
  expect(relativeText("2026-11-30T12:00:20.000Z", now)).toBe("just now");
  expect(relativeText("2026-11-30T12:12:00.000Z", now)).toBe("in 12 min");
  expect(relativeText("2026-11-30T09:00:00.000Z", now)).toBe("3 h ago");
  expect(relativeText("2026-12-02T12:00:00.000Z", now)).toBe("in 2 d");
});

test("local text is the clock time, with a weekday or date when it is not today", () => {
  const today = new Date(now.getTime() + 5 * 60_000).toISOString();
  expect(localText(today, now)).toMatch(/^\d\d:\d\d$/);
  expect(localText("2026-11-28T12:00:00.000Z", now)).toMatch(/^[A-Z][a-z]{2} \d\d:\d\d$/);
  expect(localText("2026-10-01T12:00:00.000Z", now)).toMatch(/^\d{1,2} Oct \d\d:\d\d$/);
  expect(localText("2025-10-01T12:00:00.000Z", now)).toContain("2025");
});

test("when text never shows the raw ISO", () => {
  const t = whenText("2026-11-27T10:00:44.000Z", now);
  expect(t).toMatch(/^3 d ago, /);
  expect(t).not.toContain("T10:00");
});

test("a distance that rounds up to the next unit reads in that unit", () => {
  expect(relativeText(new Date(now.getTime() + 59 * 60_000 + 40_000).toISOString(), now)).toBe("in 1 h");
  expect(relativeText(new Date(now.getTime() + 59 * 60_000 + 20_000).toISOString(), now)).toBe("in 59 min");
  expect(relativeText(new Date(now.getTime() + 23 * 3_600_000 + 40 * 60_000).toISOString(), now)).toBe("in 1 d");
  expect(relativeText(new Date(now.getTime() - 23 * 3_600_000 - 40 * 60_000).toISOString(), now)).toBe("1 d ago");
  expect(relativeText(new Date(now.getTime() + 23 * 3_600_000 + 20 * 60_000).toISOString(), now)).toBe("in 23 h");
});

test("a next time that has passed reads due or overdue, never ago", () => {
  expect(whenText("2026-11-24T12:00:00.000Z", now, { next: true })).toMatch(/^overdue by 6 d, /);
  expect(whenText("2026-11-30T11:59:30.000Z", now, { next: true })).toMatch(/^due now, /);
  expect(whenText("2026-11-30T12:00:00.000Z", now, { next: true })).toMatch(/^due now, /);
  expect(whenText("2026-11-30T12:12:00.000Z", now, { next: true })).toMatch(/^in 12 min, /);
  // A last time in the past still reads ago.
  expect(whenText("2026-11-24T12:00:00.000Z", now)).toMatch(/^6 d ago, /);
});

test("a string that is not a date is shown as it is", () => {
  expect(whenText("not a date", now)).toBe("not a date");
  expect(whenText("", now, { next: true })).toBe("");
});
