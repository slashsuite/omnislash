import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { attributeUsageRequests } from "../src/usage-attribution";
import { projectUsageDay } from "../src/usage-day";
import { usageLedger, type UsageObservation } from "../src/usage-ledger";
import { priceUsage, type RateEvidence } from "../src/usage-pricing";

const day = "2026-12-31";
const start = Date.UTC(2026, 11, 30, 22);
const end = Date.UTC(2026, 11, 31, 22);
const sample: UsageObservation = {
  machineId: "desk", provider: "codex", model: "sample", responseId: "one", timestampMs: start,
  uncachedInputTokens: 1, cachedInputTokens: 0, cacheCreationTokens: 2, outputTokens: 4, reasoningTokens: 3,
};

function allocate(observations: UsageObservation[], facts: unknown[] = [], mirror = false) {
  using db = new Database(":memory:");
  const ledger = usageLedger(db);
  const batch = { producerId: "fixture", sequence: 1, sourceVersion: "sample", capturedAtMs: end + 2 };
  ledger.append({ ...batch, machineId: "desk", observations });
  if (mirror) ledger.append({ ...batch, machineId: "mirror", observations: [{ ...sample, machineId: "mirror" }] });
  return attributeUsageRequests(ledger.reconcile().keyed.requests, facts).allocations;
}

function rates(provider: RateEvidence["provider"]): RateEvidence[] {
  return (["input", "cacheRead", "cacheWrite", "output"] as const).map(category => ({
    provider, model: "sample", category, source: "fixture", version: "first",
    effectiveFromMs: start, effectiveUntilMs: end, usdPerMillion: "0.000001",
  }));
}

test("SAST selects accepted keys once and conserves counts and exact prices across attribution kinds", () => {
  const fact = { provider: "codex", scope: { responseId: "one" }, confidence: "verified",
    source: "fixture", project: "sample", ticket: "one", role: "author", stage: "plan" };
  const pr = { repo: "sample/repo", number: 1, head: "a".repeat(40) };
  const allocations = allocate([
    sample, { ...sample, responseId: null },
    { ...sample, responseId: "before", timestampMs: start - 1 },
    { ...sample, provider: "claude", timestampMs: start + 1, cachedInputTokens: null, reasoningTokens: null },
    { ...sample, provider: "antigravity", timestampMs: end - 1, uncachedInputTokens: 5 },
    { ...sample, responseId: "after", timestampMs: end },
    { ...sample, responseId: "later", timestampMs: end + 1 },
  ], [
    { ...fact, eventId: "plan" }, { ...fact, eventId: "other", ticket: "two" },
    { ...fact, provider: "claude", eventId: "guess", confidence: "inferred" },
    { ...fact, provider: "antigravity", eventId: "first", pr },
    { ...fact, provider: "antigravity", eventId: "next", pr: { ...pr, head: "b".repeat(40) } },
  ], true).reverse();
  const evidence = [...rates("codex"), ...rates("claude"), ...rates("antigravity")];
  const before = structuredClone([allocations, evidence]);
  const result = projectUsageDay(day, allocations, evidence);
  expect(result).toMatchObject({ day, startMs: start, endMs: end, coverage: "partial" });
  expect([allocations, evidence]).toEqual(before);
  expect(projectUsageDay(day, allocations.toReversed(), evidence.toReversed())).toEqual(result);
  expect(result.rows.map(({ allocation: a }) => [a.request.provider, a.request.responseId, a.kind])).toEqual([
    ["antigravity", "one", "exclusive"], ["claude", "one", "unknown"], ["codex", "one", "shared"],
  ]);
  expect(result.rows[2]!.allocation.request.origins).toHaveLength(2);
  expect(result.rows[0]!.allocation.evidence.map(f => f.pr?.head)).toEqual([pr.head, "b".repeat(40)]);
  for (const row of result.rows) expect(row.price).toEqual(priceUsage(row.allocation.request, evidence));

  const { all, exclusive, shared, unknown } = result;
  const parts = [exclusive, shared, unknown];
  expect(parts.map(p => p.requestCount)).toEqual([1, 1, 1]);
  expect(all.requestCount).toBe(3);
  for (const key of ["uncachedInputTokens", "cachedInputTokens", "cacheCreationTokens", "outputTokens", "reasoningTokens"] as const) {
    for (const bucket of [all, ...parts]) {
      const counts = result.rows.filter(({ allocation }) => bucket === all || result[allocation.kind] === bucket)
        .map(({ allocation }) => allocation.request[key]);
      expect(bucket[key]).toEqual({
        known: counts.reduce<number>((sum, n) => sum + (n ?? 0), 0),
        unknownRequests: counts.filter(n => n === null).length,
      });
    }
  }
  expect(parts.map(p => p.knownSubtotalUsd)).toEqual(["0.000000000011", "0.000000000007", "0.000000000007"]);
  expect(parts.map(p => p.totalUsd)).toEqual(["0.000000000011", "0.000000000007", null]);
  expect(all.knownSubtotalUsd).toBe("0.000000000025");
  expect(all.totalUsd).toBeNull();
});

test("effective rate switch retains provenance, exact carry and response ordering", () => {
  const change = start + 123;
  const allocations = allocate([
    { ...sample, responseId: "z", timestampMs: change - 1 },
    { ...sample, responseId: "a", timestampMs: change },
  ]);
  const [input, ...others] = rates("codex");
  const next = { ...input!, effectiveFromMs: change, version: "next", usdPerMillion: "999999.999987" };
  const result = projectUsageDay(day, allocations.reverse(), [...others, { ...input!, effectiveUntilMs: change }, next]);
  expect(result.rows.map(r => r.allocation.request.responseId)).toEqual(["a", "z"]);
  expect(result.rows[0]!.price.categories.input.evidence).toEqual(next);
  expect(result.rows[1]!.price.categories.input.evidence?.version).toBe("first");
  expect(result.all.totalUsd).toBe("1");
  expect(result.unknown.totalUsd).toBe("1");
  expect(result.coverage).toBe("partial");
  expect(result.shared.totalUsd).toBeNull();
});

test("rate gaps and conflicts retain known costs, distinct from a complete zero", () => {
  const allocations = allocate([sample]);
  const [input, , ...others] = rates("codex");
  const result = projectUsageDay(day, allocations, [input!, { ...input!, version: "other" }, ...others]);
  const { categories } = result.rows[0]!.price;
  expect(categories.input.status).toBe("ambiguous-rate");
  expect(categories.cacheRead.status).toBe("missing-rate");
  expect(result.all).toMatchObject({ knownSubtotalUsd: "0.000000000006", totalUsd: null });
  expect(projectUsageDay(day, allocations, rates("codex").map(r => ({ ...r, usdPerMillion: "0" }))).all.totalUsd).toBe("0");
});

test("strict Gregorian dates, leap midnight and empty partial coverage", () => {
  for (const invalid of ["1999-12-31", "2100-01-01", "2026-02-29", "2024-04-31", "2026-00-01", "2026-1-01", day + "\n"]) {
    expect(() => projectUsageDay(invalid, [], [])).toThrow(/^Invalid usage day$/);
  }
  const leap = projectUsageDay("2000-02-29", [], []);
  expect(leap.startMs).toBe(Date.UTC(2000, 1, 28, 22));
  expect(leap.endMs).toBe(Date.UTC(2000, 1, 29, 22));
  expect(leap.rows).toEqual([]);
  expect(leap.coverage).toBe("partial");
  for (const bucket of [leap.all, leap.exclusive, leap.shared, leap.unknown]) {
    expect(bucket).toMatchObject({ requestCount: 0, knownSubtotalUsd: "0", totalUsd: null });
  }
});

test("duplicate keys are rejected even outside the day, before pricing", () => {
  for (const timestampMs of [start, end]) {
    const allocations = allocate([{ ...sample, timestampMs }]);
    expect(() => projectUsageDay(day, [...allocations, ...allocations], [])).toThrow(/^Duplicate usage request$/);
  }
});

test("safe provider groups can overflow when combined", () => {
  const allocations = allocate([{ ...sample, uncachedInputTokens: Number.MAX_SAFE_INTEGER }, { ...sample, provider: "claude" }]);
  expect(allocations).toHaveLength(2);
  expect(() => projectUsageDay(day, allocations, [])).toThrow(/^Unsafe token subtotal$/);
});
