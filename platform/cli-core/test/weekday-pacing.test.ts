import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { weekdayElapsedPercent, type PacingSource } from "../../../apps/cli/src/commands/usage.ts";
import { paceGate } from "../../../apps/cli/src/usage-gate.ts";

// The share of the week gone counts weekday time only, in local time, so it holds still over a weekend.
// Set before the describe bodies run, since they build their dates while the file is collected.
const savedTz = process.env.TZ;
process.env.TZ = "Africa/Johannesburg";
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);

describe("weekdayElapsedPercent", () => {
  // Tue 24 Nov 03:00 to Tue 1 Dec 03:00 holds 120 weekday hours.
  const start = at(2026, 11, 24, 3);
  const end = at(2026, 12, 1, 3);

  test("a window opening Tue 03:00, read at Tue 14:30", () => {
    expect(weekdayElapsedPercent(start, end, at(2026, 11, 24, 14, 30))).toBeCloseTo((11.5 / 120) * 100, 6);
  });

  test("Saturday noon and Sunday noon read the same as Friday 24:00", () => {
    const friday = weekdayElapsedPercent(start, end, at(2026, 11, 28, 0));
    expect(friday).toBeCloseTo(77.5, 6);
    expect(weekdayElapsedPercent(start, end, at(2026, 11, 28, 12))).toBeCloseTo(friday, 6);
    expect(weekdayElapsedPercent(start, end, at(2026, 11, 29, 12))).toBeCloseTo(friday, 6);
  });

  test("a window wholly on a weekend reads 100", () => {
    expect(weekdayElapsedPercent(at(2026, 11, 28), at(2026, 11, 30), at(2026, 11, 28, 12))).toBe(100);
  });

  test("clamps to 0 before the window and 100 after it", () => {
    expect(weekdayElapsedPercent(start, end, at(2026, 11, 20))).toBe(0);
    expect(weekdayElapsedPercent(start, end, at(2026, 12, 5))).toBe(100);
  });

  test("across a daylight saving change the share only rises and stays inside 0..100", () => {
    const tz = process.env.TZ;
    process.env.TZ = "Europe/London";
    try {
      const s = at(2026, 10, 20, 3);
      const e = at(2026, 10, 27, 3);
      let last = -1;
      for (let t = s.getTime() - 3_600_000; t <= e.getTime() + 3_600_000; t += 3_600_000) {
        const p = weekdayElapsedPercent(s, e, new Date(t));
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThanOrEqual(100);
        expect(p).toBeGreaterThanOrEqual(last);
        last = p;
      }
      expect(last).toBe(100);
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
});

describe("paceGate", () => {
  // Read at Tue 14:30 in the window above, 9.6% of the week is gone.
  const now = at(2026, 11, 24, 14, 30);
  function cache(usedPercent: number): string {
    const dir = mkdtempSync(join(tmpdir(), "ob-pace-round-"));
    const file = join(dir, "claudeAgent.json");
    const windows = [{ id: "seven_day", usedPercent, resetsAt: at(2026, 12, 1, 3).toISOString() }];
    writeFileSync(file, JSON.stringify({ usageLimits: { checkedAt: new Date(now.getTime() - 60_000).toISOString(), windows } }));
    return file;
  }
  const source: PacingSource = { provider: "claude", cacheFile: "claudeAgent.json", windowId: "seven_day" };

  test("judges the gap as printed: 10.4 points reads as 10, not ahead; 11.4 reads as 11, ahead", () => {
    const files = [cache(20), cache(21)];
    try {
      expect(paceGate(now, files[0], source)).toMatchObject({ unknown: false, ahead: false });
      expect(paceGate(now, files[1], source)).toMatchObject({ unknown: false, ahead: true });
    } finally {
      for (const f of files) rmSync(join(f, ".."), { recursive: true, force: true });
    }
  });
});
