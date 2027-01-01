import { expect, test } from "bun:test";
import { parseUsageControl } from "../src/usage-control.ts";

const sinceDay = "2026-12-31";
const untilDay = "2027-01-01";
const request = { machine: "fixture", sinceDay, untilDay };
const readAt = "2027-01-02T01:02:03.000Z";
const source = { status: "ok", skippedFiles: 0, malformedRecords: 0, sourcePath: "private" };
const counts = (n: number) => ({
  uncachedInputTokens: n, cachedInputTokens: 2 * n, cacheCreationTokens: 3 * n,
  outputTokens: 4 * n, reasoningTokens: 3 * n,
});
const price = { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 };
const row = {
  day: sinceDay, provider: "claude", model: "shared", records: 2, totals: counts(1),
  costSource: "modelPriced", unpricedRecords: 0, categoryCostUsd: price,
  sessions: 99, costUsd: 0, t3CostUsd: 8, fingerprint: "private",
};
function snapshot(...buckets: unknown[]) {
  return {
    contractVersion: 6, timeZone: "UTC", sinceDay, untilDay, readAt, buckets,
    totals: counts(buckets.length), totalTokens: 10 * buckets.length,
    sources: [source], message: "private",
  };
}
const parse = (value: unknown) => parseUsageControl(value, request);

test("inclusive UTC year boundary, split tuples and shared models across providers", () => {
  const input = snapshot({ ...row, day: untilDay, provider: "codex" }, row,
    { ...row, provider: "antigravity" }, { ...row, records: 5 });
  const before = structuredClone(input);
  const result = parse(input);
  const group = {
    day: sinceDay, provider: "claude", model: "shared", records: 2, totals: counts(1),
    knownCategoryCostUsd: price, unpricedRecords: 0, totalCostUsd: 10,
  };
  expect(result).toEqual({
    ...request, timeZone: "UTC", readAt, sourcesComplete: true, totalTokens: 40, totals: counts(4),
    groups: [
      { ...group, provider: "antigravity" },
      { ...group, records: 7, totals: counts(2), totalCostUsd: 20,
        knownCategoryCostUsd: { input: 2, cacheRead: 4, cacheWrite: 6, output: 8 } },
      { ...group, day: untilDay, provider: "codex" },
    ],
  });
  expect(input).toEqual(before);
  result.groups[0]!.totals.outputTokens = 100;
  result.groups[0]!.knownCategoryCostUsd.input = 100;
  result.totals.outputTokens = 100;
  expect(input).toEqual(before);
});

test("floating point addition and exact tuple order are independent of bucket order", () => {
  const rows = [1e16, 1, 1].map(input => ({ ...row, categoryCostUsd: { ...price, input } }));
  const input = snapshot(...rows, { ...row, model: "Shared" }, { ...row, day: untilDay });
  const result = parse(input);
  expect(result.groups.map(g => g.model)).toEqual(["Shared", "shared", "shared"]);
  expect(parse({ ...input, buckets: [...input.buckets].reverse() })).toEqual(result);
});

test("unknown pricing discards the entire bucket while retaining known subtotals", () => {
  for (const change of [
    { costSource: "other" }, { unpricedRecords: 1 }, { unpricedRecords: undefined },
    { categoryCostUsd: undefined }, { categoryCostUsd: { input: 1 } },
    ...[-1, Infinity, "0", null].map(output => ({ categoryCostUsd: { ...price, output } })),
  ]) {
    expect(parse(snapshot(row, { ...row, ...change })).groups[0]).toMatchObject({
      knownCategoryCostUsd: price, unpricedRecords: 2, totalCostUsd: null,
    });
  }
  const zero = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  expect(parse(snapshot({ ...row, categoryCostUsd: zero })).groups[0]?.totalCostUsd).toBe(0);
});

test("empty snapshot has no inferred activity and reports source evidence separately", () => {
  expect(parse(snapshot()).groups).toEqual([]);
  for (const sources of [undefined, {}, [], [null], [source, {}], [{ ...source, status: "error" }],
    ...[1, "0", undefined].flatMap(n => [[{ ...source, skippedFiles: n }], [{ ...source, malformedRecords: n }]])]) {
    expect(parse({ ...snapshot(), sources }).sourcesComplete).toBe(false);
  }
});

function invalid(value: unknown, window = request) {
  expect(() => parseUsageControl(value, window)).toThrow(/^Invalid usage snapshot$/);
}

test("strict contract, calendar and UTC timestamps with fixed errors", () => {
  for (const change of [
    { contractVersion: "6" }, { timeZone: "private" }, { sinceDay: untilDay }, { untilDay: sinceDay },
    { readAt: "2026-02-29T00:00:00Z" }, { readAt: "2027-01-01T24:00:00Z" },
    { readAt: "2027-01-01T00:00:00+02:00" }, { buckets: {} }, { totalTokens: 13 },
  ]) invalid({ ...snapshot(row), ...change });
  for (const day of ["2026-02-29", "2026-1-01", "2027-01-02"]) {
    invalid({ ...snapshot(), sinceDay: day }, { ...request, sinceDay: day });
  }
  const single = { ...request, sinceDay: "2028-02-29", untilDay: "2028-02-29" };
  expect(parseUsageControl({ ...snapshot(), ...single }, single).groups).toEqual([]);
  invalid(snapshot(), { ...request, machine: " " });
  invalid(null);
  for (const change of [{ day: "2026-12-30" }, { day: "2027-01-02" }, { provider: "private" },
    { model: " " }, { model: null }, { records: -1 }, { totals: null }]) invalid(snapshot({ ...row, ...change }));
});

test("each count is required, safe and reconciled, with reasoning inside output", () => {
  for (const key of Object.keys(row.totals)) {
    for (const bad of [undefined, -1, 0.5, "1", Number.MAX_SAFE_INTEGER + 1]) {
      invalid({ ...snapshot(), buckets: [{ ...row, totals: { ...counts(0), [key]: bad } }] });
    }
    invalid({ ...snapshot(row), totals: { ...counts(1), [key]: 0 } });
  }
  invalid(snapshot({ ...row, totals: { ...counts(1), reasoningTokens: 5 } },
    { ...row, totals: { ...counts(1), reasoningTokens: 1 } }));
});

test("rejects unsafe record, token and cost sums", () => {
  invalid(snapshot(row, { ...row, records: Number.MAX_SAFE_INTEGER }));
  const totals = { ...counts(0), uncachedInputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 };
  invalid({ ...snapshot({ ...row, totals }), totals, totalTokens: Number.MAX_SAFE_INTEGER + 1 });
  const huge = { ...row, categoryCostUsd: { ...price, input: Number.MAX_VALUE } };
  invalid(snapshot(huge, huge));
  invalid(snapshot({ ...huge, categoryCostUsd: { ...huge.categoryCostUsd, output: Number.MAX_VALUE } }));
});
