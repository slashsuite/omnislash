import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { parseUsageControl } from "../src/usage-control";
import { usageLedger, type UsageObservation } from "../src/usage-ledger";
import { reconcileUsageDay } from "../src/usage-reconciliation";

const day = "2024-02-29";
const start = Date.parse(day);
const end = Date.parse("2024-03-01");
const readAt = "2024-03-02T01:00:00Z";
const counts = (n: number) => ({
  uncachedInputTokens: n, cachedInputTokens: 2 * n, cacheCreationTokens: 0,
  outputTokens: 4 * n, reasoningTokens: n,
});
const event: UsageObservation = {
  machineId: "air", provider: "codex", model: "shared", responseId: "one", timestampMs: start, ...counts(1),
};
function page(machineId: string, ...rows: Partial<UsageObservation>[]) {
  using db = new Database(":memory:");
  const ledger = usageLedger(db);
  ledger.append({
    machineId, producerId: "local", sequence: 1, sourceVersion: "fixture", capturedAtMs: end,
    observations: rows.map(row => ({ ...event, ...row, machineId })),
  });
  return ledger.page(machineId, "local", 0, 1);
}

function control(machine: string, n: number, model = "shared", complete = true) {
  const range = { sinceDay: day, untilDay: "2024-03-01" };
  return parseUsageControl({
    ...range, timeZone: "UTC", contractVersion: 6, readAt,
    buckets: [
      { day, provider: "codex", model, records: 3, totals: counts(n) },
      { day: range.untilDay, provider: "codex", model, records: 1, totals: counts(1) },
    ],
    totals: counts(n + 1), totalTokens: 7 * (n + 1),
    sources: [{ status: "ok", skippedFiles: complete ? 0 : 1, malformedRecords: 0 }],
  }, { machine, ...range });
}
const base = { day, expectedMachines: ["air"], batches: page("air", {}), controls: [control("air", 1)] };

test("mirrors fill union facts only, residuals explain local gaps and controls stay local", () => {
  const local = { cachedInputTokens: null };
  const residual = { responseId: null };
  const input = {
    day, expectedMachines: ["desk", "air"],
    batches: [
      ...page("desk", {}, { provider: "claude" }, { provider: "antigravity" }),
      ...page("air", local, local, { ...local, turnId: "other" }, residual, residual),
    ],
    controls: [control("desk", 0), control("air", 3, "shared", false)],
  };
  const before = structuredClone(input);
  const report = reconcileUsageDay(input);
  expect(input).toEqual(before);
  expect(reconcileUsageDay({
    ...input, controls: input.controls.toReversed(), expectedMachines: input.expectedMachines.toReversed(),
    batches: input.batches.toReversed().map(b => ({ ...b, observations: b.observations.toReversed() })),
  })).toEqual(report);
  expect(report.scope).toBe("partial");
  const [air, desk] = report.machines;
  expect(air).toMatchObject({ machineId: "air", missingControl: false, sourcesComplete: false, readAt, empty: false });
  const row = air!.rows[0]!;
  expect(row.keyed.count).toBe(1);
  expect(row.residual.count).toBe(2);
  expect(row.control?.totals.outputTokens).toEqual({ known: 12, unknown: 0 });
  expect(row.keyed.totals.cachedInputTokens).toEqual({ known: 0, unknown: 1 });
  expect(row.gaps.cachedInputTokens).toEqual({ controlMinusKeyed: null, controlMinusKeyedMinusResidual: null });
  expect(row.gaps.outputTokens).toEqual({ controlMinusKeyed: 8, controlMinusKeyedMinusResidual: 0 });
  expect(row.gaps.reasoningTokens).toEqual({ controlMinusKeyed: 2, controlMinusKeyedMinusResidual: 0 });
  expect(row.gaps.cacheCreationTokens.controlMinusKeyed).toBe(0);
  expect(desk!.sourcesComplete).toBe(true);
  expect(desk!.rows.map(r => r.provider)).toEqual(["antigravity", "claude", "codex"]);
  expect(desk!.rows[0]!.control).toBeNull();
  expect(desk!.rows[0]!.gaps.outputTokens).toEqual({ controlMinusKeyed: null, controlMinusKeyedMinusResidual: null });
  expect(desk!.rows[2]!.gaps.outputTokens).toEqual({ controlMinusKeyed: -4, controlMinusKeyedMinusResidual: -4 });
  expect(report.union.rows.map(r => [r.provider, r.count])).toEqual([["antigravity", 1], ["claude", 1], ["codex", 1]]);
  expect(report.union.rows[2]!.totals.cachedInputTokens).toEqual({ known: 2, unknown: 0 });
  expect(report.union.rows[2]!.totals.outputTokens.known).toBe(4);
  expect(JSON.stringify(report)).not.toContain("Cost");
});

test("quarantine precedes UTC selection, including invalid and entirely out-of-day keys", () => {
  const batches = [
    ...page("air", {}, { responseId: "local" }, { responseId: "local", timestampMs: end },
      { responseId: "outside", timestampMs: end }, { responseId: "outside", timestampMs: end + 1 }),
    ...page("desk", { timestampMs: start - 1 }),
  ];
  // Simulate an invalid keyed observation at the reducer boundary.
  batches[0] = { ...batches[0]!, observations: [...batches[0]!.observations, { ...event, responseId: "bad", model: "" }] };
  const report = reconcileUsageDay({ ...base, expectedMachines: ["air", "desk"], batches });
  expect(report.machines[0]!.diagnostics).toEqual({ conflictingKeys: 3, invalidObservationCount: 1 });
  expect(report.machines[0]!.rows[0]!.gaps.outputTokens.controlMinusKeyed).toBe(0);
  expect(report.union).toEqual({ diagnostics: { conflictingKeys: 4, invalidObservationCount: 1 }, rows: [] });
});

test("UTC endpoints, empty machines, unknown residuals and absent buckets", () => {
  const batches = page("air",
    { timestampMs: start - 1, responseId: "before" }, { responseId: "after", timestampMs: end },
    { model: "z", outputTokens: null }, { model: "a", timestampMs: end - 1, responseId: "last" },
    { responseId: null, cachedInputTokens: null }, { responseId: null, timestampMs: end },
    { responseId: null, timestampMs: start - 1 }, { responseId: null, model: "only", timestampMs: end - 1 });
  const result = reconcileUsageDay({ ...base, batches, expectedMachines: ["air", "desk", "empty"],
    controls: [...base.controls, control("desk", 2)] });
  const [air, desk, empty] = result.machines;
  expect(empty).toMatchObject({ empty: true, missingControl: true, sourcesComplete: null, readAt: null, rows: [] });
  expect(air!.rows.map(r => r.model)).toEqual(["a", "only", "shared", "z"]);
  expect(air!.rows[2]!.gaps.cachedInputTokens).toEqual({ controlMinusKeyed: 2, controlMinusKeyedMinusResidual: null });
  expect(air!.rows[2]!.gaps.outputTokens.controlMinusKeyedMinusResidual).toBe(0);
  expect(desk!.rows[0]!.gaps.outputTokens).toEqual({ controlMinusKeyed: 8, controlMinusKeyedMinusResidual: 8 });
  expect(result.union.rows.map(r => r.model)).toEqual(["a", "z"]);
  expect(result.union.rows[1]!.totals.outputTokens).toEqual({ known: 0, unknown: 1 });
  expect(reconcileUsageDay({ ...base, controls: [] }).machines[0]!.rows[0]!.gaps.outputTokens.controlMinusKeyed).toBeNull();
});

test("reject malformed days, duplicate identities, unexpected machines and mismatched controls", () => {
  for (const invalid of ["1999-12-31", "2100-01-01", "2023-02-29", "2024-2-29", "2024-02-29T00:00:00Z"]) {
    expect(() => reconcileUsageDay({ ...base, day: invalid, controls: [] })).toThrow("Invalid usage comparison");
  }
  for (const valid of ["2000-02-29", "2099-12-31"]) {
    expect(reconcileUsageDay({ ...base, day: valid, controls: [] }).day).toBe(valid);
  }
  const unsafe = control("air", 1);
  unsafe.groups[1]!.totals.outputTokens = Number.MAX_SAFE_INTEGER + 1;
  for (const change of [
    { controls: [unsafe] },
    { batches: [{ ...base.batches[0]!, observations: [{ ...event, outputTokens: -1 }] }] },
    { expectedMachines: [] }, { expectedMachines: ["air", " "] }, { expectedMachines: ["air", "air"] },
    { batches: [...base.batches, ...base.batches] }, { batches: page("desk", {}) },
    { batches: [{ ...base.batches[0]!, observations: [{ ...event, machineId: "desk" }] }] },
    { controls: [...base.controls, ...base.controls] }, { controls: [control("desk", 1)] },
    { day: "2024-02-28" }, { day: "2024-03-02" }, { controls: [{ ...base.controls[0]!, timeZone: "local" }] },
  ]) expect(() => reconcileUsageDay({ ...base, ...change })).toThrow("Invalid usage comparison");
});

test("unsafe input-wide subtotals fail even outside the day, including union-only overflow and signed gaps", () => {
  const huge = { uncachedInputTokens: Number.MAX_SAFE_INTEGER, timestampMs: end };
  const other = { responseId: "second", timestampMs: end };
  for (const batches of [
    page("air", huge, other), [...page("air", huge), ...page("desk", other)],
    page("air", { ...huge, responseId: null }, { ...other, responseId: null }),
    page("air", { ...huge, timestampMs: start }, { responseId: null, uncachedInputTokens: 2 }),
  ]) expect(() => reconcileUsageDay({ ...base, expectedMachines: ["air", "desk"], batches })).toThrow();
});
