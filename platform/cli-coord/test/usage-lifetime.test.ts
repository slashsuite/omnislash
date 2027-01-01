import { expect, test } from "bun:test";
import { attributeUsageRequests } from "../src/usage-attribution";
import { projectUsageDay, projectUsageLifetime } from "../src/usage-day";
import type { UsageObservation } from "../src/usage-ledger";
import type { RateEvidence } from "../src/usage-pricing";
import { reduceUsageRequests } from "../src/usage-requests";
import { indexUsageDay, indexUsageLifetime } from "../src/usage-views";
import { projectUsageWindow } from "../src/usage-window";

const day = "2027-01-01";
const cutoff = Date.UTC(2027, 0, 1, 22);
const older = Date.UTC(2026, 11, 20);
const sample: UsageObservation = {
  machineId: "desk", provider: "codex", model: "sample", responseId: "common", timestampMs: cutoff - 1,
  uncachedInputTokens: 1, cachedInputTokens: 0, cacheCreationTokens: 2, outputTokens: 4, reasoningTokens: 3,
};
const headA = "a".repeat(40);
const headB = "b".repeat(40);
const pr = { repo: "sample/repo", number: 1, head: headA };
const fact = {
  provider: "codex", scope: { responseId: "common" }, confidence: "verified",
  source: "fixture", project: "sample", ticket: "first", role: "work", stage: "review", pr,
};
const rates: RateEvidence[] = (["input", "cacheRead", "cacheWrite", "output"] as const).map(category => ({
  provider: "codex", model: "sample", category, source: "fixture", version: "first",
  effectiveFromMs: 0, effectiveUntilMs: cutoff + 1, usdPerMillion: "0.000001",
}));
rates.push({ ...rates[3]!, provider: "claude" });

function allocate(observations: UsageObservation[], facts: unknown[] = []) {
  return attributeUsageRequests(reduceUsageRequests(observations).requests, facts).allocations;
}

function fixture(olderTimestamp: number) {
  return allocate([
    sample,
    { ...sample, provider: "claude", cachedInputTokens: null, reasoningTokens: null },
    { ...sample, responseId: "older", timestampMs: olderTimestamp },
    { ...sample, responseId: "unlinked" },
    { ...sample, responseId: "at-cutoff", timestampMs: cutoff },
  ], [
    { ...fact, eventId: "first" },
    { ...fact, eventId: "repeat", stage: "building" },
    { ...fact, eventId: "second", ticket: "second", pr: { ...pr, head: headB } },
    { ...fact, eventId: "older", scope: { responseId: "older" } },
    { ...fact, eventId: "inferred", provider: "claude", confidence: "inferred" },
  ]);
}

test("lifetime and day agree on the same Johannesburg day's rows, summaries and indexes", () => {
  const allocations = fixture(cutoff - 86_400_000);
  const daily = projectUsageDay(day, allocations, rates);
  const lifetime = projectUsageLifetime(cutoff, allocations, rates);
  const { day: date, startMs, endMs, ...dailyProjection } = daily;
  const { observedAtMs, ...lifetimeProjection } = lifetime;
  expect([date, startMs, endMs, observedAtMs]).toEqual([day, cutoff - 86_400_000, cutoff, cutoff]);
  expect(lifetimeProjection).toEqual(dailyProjection);
  const { day: dailyReference, ...dailyIndex } = indexUsageDay(daily);
  const { lifetime: lifetimeReference, ...lifetimeIndex } = indexUsageLifetime(lifetime);
  expect(dailyReference).toBe(daily);
  expect(lifetimeReference).toBe(lifetime);
  expect(lifetimeIndex).toEqual(dailyIndex);
});

test("lifetime retains older revisions and prices each accepted key once across overlapping memberships", () => {
  const allocations = fixture(older);
  const inputs = structuredClone([allocations, rates]);
  const result = projectUsageLifetime(cutoff, allocations, rates);
  const beforeIndex = structuredClone(result);
  const index = indexUsageLifetime(result);
  expect([allocations, rates]).toEqual(inputs);
  expect(result).toEqual(beforeIndex);
  expect(index.lifetime).toBe(result);
  expect(indexUsageLifetime(projectUsageLifetime(cutoff, allocations.toReversed(), rates.toReversed()))).toEqual(index);

  expect(result.rows.map(({ allocation: { request } }) => [request.provider, request.responseId])).toEqual([
    ["claude", "common"], ["codex", "common"], ["codex", "older"], ["codex", "unlinked"],
  ]);
  const window = projectUsageWindow(cutoff, allocations, rates);
  const windowRows = [...window.completeDays, window.today].flatMap(entry => entry.index.day.rows);
  expect(windowRows.some(({ allocation }) => allocation.request.responseId === "older")).toBe(false);
  expect(result.rows[2]!.allocation.request.timestampMs).toBe(older);
  expect(result.rows[0]!.allocation.evidence.map(({ confidence }) => confidence)).toEqual(["inferred"]);
  expect(result.rows[3]!.allocation.evidence).toEqual([]);
  expect(index.groupedViewsAdditive).toBe(false);
  expect(index.tickets).toEqual([
    { project: "sample", ticket: "first", rowIndexes: [1, 2] },
    { project: "sample", ticket: "second", rowIndexes: [1] },
  ]);
  expect(index.prs).toEqual([{
    repo: pr.repo, number: pr.number, rowIndexes: [1, 2],
    heads: [{ head: headA, rowIndexes: [1, 2] }, { head: headB, rowIndexes: [1] }],
  }]);
  expect(index.unlinked).toEqual({ tickets: [0, 3], prs: [0, 3], lifecycle: [0, 3] });
  expect(result.rows.map(({ price }) => [price.knownSubtotalUsd, price.totalUsd])).toEqual([
    ["0.000000000004", null],
    ["0.000000000007", "0.000000000007"],
    ["0.000000000007", "0.000000000007"],
    ["0.000000000007", "0.000000000007"],
  ]);
  expect(result.all).toMatchObject({
    requestCount: 4, knownSubtotalUsd: "0.000000000025", totalUsd: null,
    cachedInputTokens: { known: 0, unknownRequests: 1 }, reasoningTokens: { known: 9, unknownRequests: 1 },
  });
});

test("empty history and a zero cutoff have empty partial summaries and indexes", () => {
  const allocations = allocate([{ ...sample, timestampMs: 0 }]);
  const result = projectUsageLifetime(0, allocations, rates);
  expect(result).toEqual({ ...projectUsageLifetime(cutoff, [], rates), observedAtMs: 0 });
  expect(result.coverage).toBe("partial");
  expect(result.rows).toEqual([]);
  for (const summary of [result.all, result.exclusive, result.shared, result.unknown]) {
    expect(summary).toMatchObject({ requestCount: 0, knownSubtotalUsd: "0", totalUsd: null });
  }
  expect(indexUsageLifetime(result)).toEqual({
    lifetime: result, groupedViewsAdditive: false, tickets: [], prs: [], lifecycle: [],
    unlinked: { tickets: [], prs: [], lifecycle: [] },
  });
  expect(projectUsageLifetime(1, allocations, rates).all.requestCount).toBe(1);
  expect(projectUsageLifetime(Number.MAX_SAFE_INTEGER, allocations, rates).all.requestCount).toBe(1);
});

test("lifetime rejects invalid cutoffs, out-of-selection duplicates and unsafe token subtotals", () => {
  for (const invalid of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => projectUsageLifetime(invalid, [], [])).toThrow(new RangeError("Invalid usage lifetime observation"));
  }
  const [future] = allocate([{ ...sample, timestampMs: cutoff + 1 }]);
  expect(() => projectUsageLifetime(cutoff, [future!, future!], [])).toThrow(/^Duplicate usage request$/);

  const allocations = allocate([
    { ...sample, timestampMs: older, uncachedInputTokens: Number.MAX_SAFE_INTEGER },
    { ...sample, provider: "claude" },
  ]);
  expect(() => projectUsageLifetime(cutoff, allocations, [])).toThrow(new RangeError("Unsafe token subtotal"));
});
