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
