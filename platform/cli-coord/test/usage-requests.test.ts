import { expect, test } from "bun:test";
import { reduceUsageRequests as reduce } from "../src/usage-requests.ts";

const sample = Object.freeze({
  provider: "codex", responseId: "r", model: "m", machineId: "a", timestampMs: 0,
  uncachedInputTokens: 10, cachedInputTokens: 2, cacheCreationTokens: null,
  outputTokens: 5, reasoningTokens: 3,
});
const key = { provider: "codex", responseId: "r" } as const;
const empty = { requests: [], conflicts: [], invalidObservationCount: 0, groups: [] };

test("empty coverage creates no providers", () => {
  expect(reduce([])).toEqual(empty);
});

test("provider owns the response even when model and response ID match", () => {
  const shared = { ...sample, model: "Claude" };
  const rows = [sample, { ...shared, provider: "claude" }, { ...shared, provider: "antigravity" }];
  const result = reduce(rows);
  expect(result.requests.map(r => r.provider)).toEqual(["antigravity", "claude", "codex"]);
  expect(result.groups.map(g => [g.provider, g.model, g.outputTokens.known])).toEqual([
    ["antigravity", "Claude", 5], ["claude", "Claude", 5], ["codex", "m", 5],
  ]);
  expect(reduce(rows.reverse())).toEqual(result);
});

test("mirrors and resumed turns keep unique exact origins, billed retries count independently", () => {
  const mirror = { ...sample, machineId: "a:b", sessionId: "c", turnId: "d" };
  const resumed = { ...sample, sessionId: "b:c", turnId: "d" };
  const retry = { ...sample, responseId: "R", cachedInputTokens: null, cacheCreationTokens: 0 };
  const rows = Object.freeze([mirror, resumed, retry, sample, mirror, { ...resumed, turnId: "e" }]);
  const before = structuredClone(rows);
  const result = reduce(rows);
  expect(result.requests.map(r => r.responseId)).toEqual(["R", "r"]);
  expect(result.requests[1]!.origins).toEqual([
    { machineId: "a" }, { machineId: "a", sessionId: "b:c", turnId: "d" },
    { machineId: "a", sessionId: "b:c", turnId: "e" }, { machineId: "a:b", sessionId: "c", turnId: "d" },
  ]);
  expect(result.groups).toEqual([{
    provider: "codex", model: "m",
    uncachedInputTokens: { known: 20, unknownRequests: 0 },
    cachedInputTokens: { known: 2, unknownRequests: 1 },
    cacheCreationTokens: { known: 0, unknownRequests: 1 },
    outputTokens: { known: 10, unknownRequests: 0 },
    reasoningTokens: { known: 6, unknownRequests: 0 },
  }]);
  expect(reduce([...rows].reverse())).toEqual(result);
  expect(rows).toEqual(before);
  mirror.machineId = "changed";
  expect(reduce(before)).toEqual(result);
});

test("conflicts survive duplicates and later matching facts in any order", () => {
  for (const change of [{ model: "M" }, { timestampMs: 1 }, { cachedInputTokens: 0 }]) {
    const other = { ...sample, ...change };
    for (const rows of [[sample, sample, other], [other, sample, sample], [sample, other, sample]]) {
      expect(reduce(rows)).toEqual({ ...empty, conflicts: [key] });
    }
  }
});

test("complementary counts must still satisfy reasoning within output", () => {
  const output = { ...sample, reasoningTokens: null };
  const reasoning = { ...sample, outputTokens: null, reasoningTokens: 6 };
  for (const rows of [[output, reasoning], [reasoning, output]]) {
    expect(reduce(rows)).toEqual({ ...empty, conflicts: [key] });
  }
  const valid = { ...reasoning, reasoningTokens: 3 };
  expect(reduce([output, valid])).toEqual(reduce([sample]));
  expect(reduce([valid, output])).toEqual(reduce([sample]));
  expect(reduce([{ ...sample, reasoningTokens: 6 }])).toEqual({
    ...empty, conflicts: [key], invalidObservationCount: 1,
  });
});

test("invalid keys cannot poison another request or leak rejected metadata", () => {
  const bad = [null, [], "private", {}, { ...sample, provider: "unknown" }, { ...sample, responseId: " r" },
    Object.create(sample), { ...sample, responseId: "a\u0085b" }, { ...sample, responseId: "" }];
  expect(reduce([...bad, sample])).toEqual({ ...reduce([sample]), invalidObservationCount: bad.length });
});

test("malformed keyed evidence quarantines even when valid copies exist", () => {
  const missing: Record<string, unknown> = { ...sample };
  delete missing.cacheCreationTokens;
  const bad = [
    missing, { ...sample, message: "private" }, { ...sample, sessionId: null }, { ...sample, turnId: undefined },
    { ...sample, model: "m " }, { ...sample, machineId: "a\nb" }, { ...sample, timestampMs: -1 },
    Object.assign(Object.create({ hidden: true }), sample),
    Object.defineProperty({ ...sample }, "model", { get() { throw Error("getter"); } }),
    ...[-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "1", {}, false].map(outputTokens => ({ ...sample, outputTokens })),
  ];
  for (const row of bad) {
    expect(reduce([sample, row, sample])).toEqual({ ...empty, conflicts: [key], invalidObservationCount: 1 });
  }
});

test("only accepted distinct requests can overflow a group", () => {
  const max = { ...sample, uncachedInputTokens: Number.MAX_SAFE_INTEGER };
  const other = { ...sample, responseId: "other" };
  expect(() => reduce([max, other])).toThrow(RangeError);
  expect(reduce([max, max, other, { ...other, model: "different" }]).requests).toHaveLength(1);
  expect(reduce([max, { ...other, model: "M" }]).groups).toHaveLength(2);
});

test("inherited optional IDs do not collapse or reorder distinct origins", () => {
  const explicit = { ...sample, sessionId: "s" };
  const previous = Object.getOwnPropertyDescriptor(Object.prototype, "sessionId");
  try {
    Object.defineProperty(Object.prototype, "sessionId", { value: "s", configurable: true, writable: true });
    for (const rows of [[sample, explicit], [explicit, sample]]) {
      expect(reduce(rows).requests[0]!.origins).toEqual([{ machineId: "a" }, { machineId: "a", sessionId: "s" }]);
    }
  } finally {
    if (previous) Object.defineProperty(Object.prototype, "sessionId", previous);
    else Reflect.deleteProperty(Object.prototype, "sessionId");
  }
});

test("inherited read-only counters cannot block request or group construction", () => {
  const previous = Object.getOwnPropertyDescriptor(Object.prototype, "outputTokens");
  try {
    Object.defineProperty(Object.prototype, "outputTokens", { value: 9, configurable: true, writable: false });
    const result = reduce([sample]);
    expect(result.requests[0]!.outputTokens).toBe(5);
    expect(result.groups[0]!.outputTokens).toEqual({ known: 5, unknownRequests: 0 });
  } finally {
    if (previous) Object.defineProperty(Object.prototype, "outputTokens", previous);
    else Reflect.deleteProperty(Object.prototype, "outputTokens");
  }
});
