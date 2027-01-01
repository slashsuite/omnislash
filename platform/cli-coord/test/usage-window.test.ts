import { expect, test } from "bun:test";
import { attributeUsageRequests } from "../src/usage-attribution";
import { projectUsageDay } from "../src/usage-day";
import type { UsageObservation } from "../src/usage-ledger";
import type { RateEvidence } from "../src/usage-pricing";
import { reduceUsageRequests } from "../src/usage-requests";
import { indexUsageDay } from "../src/usage-views";
import { projectUsageWindow } from "../src/usage-window";

const dayMs = 86_400_000;
const start = Date.parse("2028-02-29T22:00:00Z");
const cutoff = start + 2;
const completeDates = [
  "2028-02-23", "2028-02-24", "2028-02-25", "2028-02-26", "2028-02-27", "2028-02-28", "2028-02-29",
];

function observation(responseId: string, timestampMs: number): UsageObservation {
  return {
    provider: "codex", machineId: "fixture", model: "sample", responseId, timestampMs,
    uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 3, reasoningTokens: 0,
  };
}

const headA = "a".repeat(40);
const headB = "b".repeat(40);
const pr = { repo: "example/project", number: 1, head: headA };
const fact = {
  eventId: "first-head", provider: "codex", scope: { responseId: "common" }, confidence: "verified",
  source: "fixture", project: "example", ticket: "alpha", role: "work", stage: "building", pr,
};
const facts = [
  fact,
  { ...fact, eventId: "second-head", ticket: "beta", pr: { ...pr, head: headB } },
  { ...fact, eventId: "inferred", confidence: "inferred", ticket: "gamma" },
  { ...fact, eventId: "cutoff", scope: { responseId: "at-cutoff" }, ticket: "excluded",
    stage: "review", pr: { ...pr, number: 2 } },
];
const categories = ["input", "cacheRead", "cacheWrite", "output"] as const;
const rates: RateEvidence[] = categories.map(category => ({
  provider: "codex", model: "sample", category, source: "fixture", version: "first",
  effectiveFromMs: start - 7 * dayMs, effectiveUntilMs: start + dayMs, usdPerMillion: "1000000",
}));
const { requests } = reduceUsageRequests([
  observation("at-cutoff", cutoff),
  observation("common", start),
  { ...observation("common", cutoff - 1), provider: "claude" },
  observation("future", cutoff + 1),
  observation("yesterday", start - 1),
  observation("oldest", start - 7 * dayMs),
  observation("too-old", start - 7 * dayMs - 1),
]);
const { allocations } = attributeUsageRequests(requests, facts);

test("composes seven contiguous complete days and a cutoff-safe partial day with original provenance", () => {
  const before = structuredClone({ allocations, rates });
  const window = projectUsageWindow(cutoff, allocations, rates);
  expect(window).toMatchObject({ timeZone: "Africa/Johannesburg", observedAtMs: cutoff, coverage: "partial" });
  expect(window.completeDays).toEqual(completeDates.map((date, offset) => ({
    startMs: start - (7 - offset) * dayMs,
    endExclusiveMs: start - (6 - offset) * dayMs,
    index: indexUsageDay(projectUsageDay(date, allocations, rates)),
  })));
  expect(window.completeDays.map(({ index }) => index.day.rows.map(({ allocation }) => allocation.request.responseId)))
    .toEqual([["oldest"], [], [], [], [], [], ["yesterday"]]);

  const beforeCutoff = allocations.filter(({ request }) => request.timestampMs < cutoff);
  expect(window.today).toEqual({
    startMs: start, endExclusiveMs: cutoff, index: indexUsageDay(projectUsageDay("2028-03-01", beforeCutoff, rates)),
  });
  const { index } = window.today;
  expect(index.day.endMs).toBe(start + dayMs);
  expect(index.day.coverage).toBe("partial");
  expect(index.day.rows.map(({ allocation }) => [allocation.request.provider, allocation.request.responseId]))
    .toEqual([["claude", "common"], ["codex", "common"]]);
  expect(index.day.rows[1]!.allocation).toBe(allocations.find(({ request }) => request.provider === "codex"
    && request.responseId === "common")!);
  expect(index.day.all).toMatchObject({ requestCount: 2, knownSubtotalUsd: "3", totalUsd: null });
  expect(index.day.shared).toMatchObject({ requestCount: 1, totalUsd: "3" });
  expect(index.groupedViewsAdditive).toBe(false);
  expect(index.prs).toEqual([{
    repo: pr.repo, number: pr.number, rowIndexes: [1],
    heads: [{ head: headA, rowIndexes: [1] }, { head: headB, rowIndexes: [1] }],
  }]);
  expect(projectUsageWindow(cutoff, beforeCutoff, rates)).toEqual(window);
  expect(projectUsageWindow(cutoff, allocations, rates)).toEqual(window);
  expect({ allocations, rates }).toEqual(before);
});

test("local New Year midnight yields seven complete days and an empty partial interval", () => {
  const midnight = Date.parse("2026-12-31T22:00:00Z");
  const { allocations: midnightAllocations } = attributeUsageRequests(
    reduceUsageRequests([observation("at-midnight", midnight)]).requests, [],
  );
  const window = projectUsageWindow(midnight, midnightAllocations, []);
  expect(window.completeDays).toEqual(
    ["2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"]
      .map((date, offset) => ({
        startMs: midnight - (7 - offset) * dayMs,
        endExclusiveMs: midnight - (6 - offset) * dayMs,
        index: indexUsageDay(projectUsageDay(date, midnightAllocations, [])),
      })),
  );
  expect(window.today).toEqual({
    startMs: midnight, endExclusiveMs: midnight, index: indexUsageDay(projectUsageDay("2027-01-01", [], [])),
  });
  expect(projectUsageWindow(midnight, [], [])).toEqual(window);
  for (const { index } of [...window.completeDays, window.today]) {
    expect(index.day.all).toMatchObject({ requestCount: 0, knownSubtotalUsd: "0", totalUsd: null });
  }
});

test("accepts both supported observation limits and rejects invalid instants and unsupported dates", () => {
  const earliest = Date.parse("2000-01-07T22:00:00Z");
  const latest = Date.parse("2099-12-31T21:59:59.999Z");
  expect(projectUsageWindow(earliest, [], []).completeDays[0]!.index.day.day).toBe("2000-01-01");
  expect(projectUsageWindow(latest, [], []).today.index.day.day).toBe("2099-12-31");
  for (const invalid of [earliest - 1, latest + 1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1,
    start + 0.5, NaN, Infinity]) {
    expect(() => projectUsageWindow(invalid, [], [])).toThrow(RangeError);
  }
});

test("rejects duplicate provider and response keys even when both copies follow the cutoff", () => {
  const future = allocations.find(({ request }) => request.responseId === "future")!;
  expect(() => projectUsageWindow(cutoff, [...allocations, future], rates)).toThrow("Duplicate usage request");
});
