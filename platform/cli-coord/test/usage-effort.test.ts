import { expect, test } from "bun:test";
import { reconcileUsageEffort, type EffortFact, type UsageRequest } from "../src/usage-effort.ts";

const turn = { machineId: "desktop", sessionId: "first", turnId: "one" };
const mirror = { ...turn, machineId: "laptop" };
const resumed = { ...mirror, sessionId: "second" };
const request = {
  provider: "codex", model: "shared", responseId: "a", timestampMs: 4, origins: [turn, mirror], weight: 7,
} satisfies UsageRequest;
const setting = {
  provider: "codex", model: "shared", scope: turn, observedAtMs: 2, source: "turn-setting",
  nativeField: "effort", nativeValue: "default", role: null, stage: null, complexity: null, eventKind: "initial",
} satisfies EffortFact;
const confirmation = { ...setting, source: "provider-confirmation", nativeValue: "low" } satisfies EffortFact;
const unsupported = {
  ...setting, source: "provider-unsupported", nativeField: null, nativeValue: null,
} satisfies EffortFact;

test("one workload partitions each paid response once per view, retaining overrides and mirrors", () => {
  const requests: UsageRequest[] = [
    request,
    { ...request, responseId: "b", origins: [turn], weight: 3 },
    { ...request, responseId: "c", origins: [resumed], weight: 1 },
    { ...request, provider: "claude", weight: 5 },
    { ...request, provider: "antigravity", model: "alternate", weight: 2 },
    { ...request, responseId: "d", origins: [{ machineId: "desktop" }], weight: 0 },
  ];
  const override = {
    ...setting, scope: { responseId: "a" }, source: "request-setting", nativeValue: "high",
    role: "analysis", stage: "planning", complexity: 10, eventKind: "override",
  } satisfies EffortFact;
  const facts: EffortFact[] = [
    setting, override, { ...confirmation, scope: mirror },
    { ...confirmation, scope: { responseId: "b" }, eventKind: "retry" },
    { ...unsupported, scope: resumed, eventKind: "resume" },
    { ...setting, provider: "claude", nativeValue: "adaptive" },
    { ...confirmation, provider: "claude", nativeValue: "low" },
    { ...unsupported, provider: "antigravity", model: "alternate", eventKind: "fallback" },
  ];
  const result = reconcileUsageEffort(requests, facts);
  expect(result.records.map(r => [r.provider, r.responseId, r.requested.nativeValue ?? r.requested.outcome,
    r.effective.nativeValue ?? r.effective.outcome])).toEqual([
    ["antigravity", "a", "unknown", "unsupported"],
    ["claude", "a", "adaptive", "low"],
    ["codex", "a", "high", "low"],
    ["codex", "b", "default", "low"],
    ["codex", "c", "unknown", "unsupported"],
    ["codex", "d", "unknown", "unknown"],
  ]);
  expect(result.records[2]!.evidence).toHaveLength(3);
  expect(result.records[2]!.evidence).toContainEqual(override);
  expect(result.records[2]!.evidence).toContainEqual(setting);
  expect(result.effective.filter(g => g.nativeValue === "low").map(g => [g.provider, g.requestCount, g.weight]))
    .toEqual([["claude", 1, 5], ["codex", 2, 10]]);
  for (const groups of [result.requested, result.effective]) {
    expect(groups.reduce((n, g) => n + g.requestCount, 0)).toBe(6);
    expect(groups.reduce((n, g) => n + g.weight, 0)).toBe(18);
  }
  const duplicate = { ...setting, scope: { turnId: "one", sessionId: "first", machineId: "desktop" } };
  const shuffled = reconcileUsageEffort(requests.reverse().map(r => ({ ...r, origins: [...r.origins].reverse() })),
    [duplicate, ...facts.reverse(), override]);
  expect(JSON.stringify(shuffled)).toBe(JSON.stringify(result));
  expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  override.complexity = 1;
  expect(shuffled.records[2]!.evidence.some(f => f.complexity === 10)).toBe(true);
  expect(result.records[2]!.origins[0]).not.toBe(turn);
});

test("specificity is independent, equal tuples agree and disagreement never uses time", () => {
  const exact = { ...confirmation, scope: { responseId: "a" } };
  const facts = [setting, { ...setting, scope: mirror, nativeField: "level" }, unsupported, exact,
    { ...exact, observedAtMs: 100 }];
  const result = reconcileUsageEffort([request], facts);
  expect(result.requested[0]).toMatchObject({ outcome: "conflict", requestCount: 1, weight: 7 });
  expect(result.effective[0]).toMatchObject({ outcome: "known", nativeField: "effort", nativeValue: "low" });
  expect(result.records[0]!.evidence).toHaveLength(5);
  for (const other of [{ ...unsupported, scope: exact.scope }, { ...exact, nativeValue: "high" }]) {
    expect(reconcileUsageEffort([request], [...facts, other]).effective[0])
      .toMatchObject({ outcome: "conflict", nativeValue: null, requestCount: 1, weight: 7 });
  }
});

test("partial origins cannot combine, other scopes and models cannot confirm a setting", () => {
  const origins = [{ machineId: "desktop", sessionId: "first" }, { machineId: "desktop", turnId: "one" }, resumed];
  const result = reconcileUsageEffort([{ ...request, origins }], [
    { ...setting, scope: resumed }, confirmation, { ...confirmation, scope: mirror },
    { ...confirmation, scope: { responseId: "a" }, model: "other" },
    { ...confirmation, scope: { responseId: "b" } }, { ...confirmation, scope: { ...resumed, turnId: "two" } },
  ]);
  expect(result.records[0]!.evidence).toEqual([{ ...setting, scope: resumed }]);
  expect(result.effective[0]!.outcome).toBe("unknown");
});

test("strict JSON boundary rejects malformed and unrelated data without echoing payloads", () => {
  const invalid = (requests: unknown, facts: unknown) =>
    expect(() => reconcileUsageEffort(requests as UsageRequest[], facts as EffortFact[]))
      .toThrow(/^Invalid usage effort input$/);
  invalid(null, []);
  invalid([], {});
  for (const patch of [
    { provider: "Codex" }, { responseId: " " }, { model: "a\u0080" }, { timestampMs: -1 }, { weight: 0.1 },
    { weight: 2 ** 53 }, { payload: "private" }, { origins: null }, { origins: [{ ...turn, extra: true }] },
    { origins: [{ machineId: "", turnId: "one" }] }, { origins: [{ ...turn, sessionId: null }] },
  ]) invalid([{ ...request, ...patch }], []);
  for (const patch of [
    { provider: "other" }, { role: "a\nb" }, { stage: "" }, { complexity: 0 }, { complexity: 11 },
    { complexity: 1.5 }, { observedAtMs: Infinity }, { source: "launch" }, { eventKind: "other" },
    { nativeField: null }, { nativeValue: {} }, { source: "provider-unsupported" }, { payload: "private" },
    { scope: { ...turn, responseId: "a" } }, { scope: { machineId: "desktop" } }, { scope: { responseId: "a" } },
    { source: "request-setting" },
  ]) invalid([], [{ ...setting, ...patch }]);
});

test("rejects duplicate keys even across models and unsafe totals across groups", () => {
  expect(() => reconcileUsageEffort([request, { ...request, model: "other" }], [])).toThrow("Duplicate usage request");
  expect(() => reconcileUsageEffort([request, { ...request, provider: "claude", weight: Number.MAX_SAFE_INTEGER }], []))
    .toThrow("Unsafe usage weight total");
});
