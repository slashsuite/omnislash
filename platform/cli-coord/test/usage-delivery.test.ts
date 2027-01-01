import { expect, test } from "bun:test";
import { attributeUsageRequests } from "../src/usage-attribution";
import { projectDeliveryUsage } from "../src/usage-delivery";
import { reconcileUsageEffort, type EffortFact } from "../src/usage-effort";
import { reduceUsageRequests } from "../src/usage-requests";

const turn = { machineId: "desk", sessionId: "session", turnId: "turn" };
const mirror = { ...turn, machineId: "laptop" };
const response = { responseId: 'reply"one' };
const observation = {
  ...turn, ...response, provider: "codex", model: "fixture", timestampMs: 4,
  uncachedInputTokens: 17, cachedInputTokens: null, cacheCreationTokens: null, outputTokens: 9, reasoningTokens: 3,
} as const;
const attribution = {
  eventId: "first-ticket", provider: "codex", scope: response, confidence: "verified",
  source: "fixture", project: "sample", ticket: "first", role: "author", stage: "planning",
} as const;
const setting = {
  provider: "codex", model: observation.model, scope: response, observedAtMs: 2, source: "request-setting",
  nativeField: "effort", nativeValue: "high", role: "author", stage: "planning", complexity: 5, eventKind: "initial",
} satisfies EffortFact;
const confirmation = { ...setting, source: "provider-confirmation", nativeValue: "low" } satisfies EffortFact;
const unknown = { outcome: "unknown", nativeField: null, nativeValue: null } as const;

test("joins reducer results by issuer and response while conserving shared request quantities", () => {
  const retry = { responseId: "retry" };
  const { requests, groups } = reduceUsageRequests([
    observation,
    { ...observation, ...mirror, cachedInputTokens: 0 },
    { ...observation, ...retry, timestampMs: 5 },
    { ...observation, provider: "claude", reasoningTokens: null, cacheCreationTokens: 4 },
    { ...observation, provider: "antigravity", outputTokens: null, reasoningTokens: null },
  ]);
  const firstFacts = [
    attribution,
    { ...attribution, eventId: "second-ticket", scope: turn, ticket: "second" },
    { ...attribution, eventId: "guess", provider: "claude", confidence: "inferred" },
    { ...attribution, eventId: "missing", scope: { responseId: "missing" } },
    { ...attribution, eventId: "wrong-case", scope: { responseId: 'Reply"one' } },
  ];
  const pr = { repo: "example/repo", number: 1, head: "a".repeat(40) };
  const link = { ...attribution, eventId: "pr-link", scope: mirror, pr };
  const late = { ...link, eventId: "pr-revision", pr: { ...pr, head: "b".repeat(40) } };
  const effortFacts: EffortFact[] = [
    setting, { ...confirmation, scope: mirror },
    { ...confirmation, scope: retry, nativeValue: "medium", eventKind: "retry" },
    { ...confirmation, scope: retry, eventKind: "retry" },
    { ...setting, provider: "claude", nativeValue: "adaptive" },
    { ...confirmation, provider: "claude", source: "provider-unsupported", nativeField: null, nativeValue: null },
    { ...setting, provider: "antigravity", nativeValue: "low" },
  ];
  const { records } = reconcileUsageEffort(requests.map(({ provider, responseId, model, timestampMs, origins }) =>
    ({ provider, responseId, model, timestampMs, origins, weight: 1 })), effortFacts);
  const initial = projectDeliveryUsage(requests, firstFacts, []);
  const attributionFacts = [...firstFacts, link, link, late];
  const before = JSON.stringify([requests, attributionFacts, effortFacts]);
  const result = projectDeliveryUsage(requests, attributionFacts, effortFacts);
  const { allocations, unmatchedEventIds } = attributeUsageRequests(requests, attributionFacts);
  expect(Object.keys(result).sort()).toEqual(["rows", "unmatchedEventIds"]);
  expect(result.unmatchedEventIds).toEqual(unmatchedEventIds);
  expect(result.unmatchedEventIds).toEqual(["missing", "wrong-case"]);
  expect(result.rows.map(({ allocation }) => allocation)).toEqual(allocations);
  expect(result.rows).toHaveLength(requests.length);
  for (const request of requests) {
    const matchesKey = ({ provider, responseId }: { provider: string; responseId: string }) =>
      provider === request.provider && responseId === request.responseId;
    const rows = result.rows.filter(({ allocation }) => matchesKey(allocation.request));
    expect(rows).toEqual([{
      allocation: allocations.find(({ request }) => matchesKey(request))!,
      effort: records.find(matchesKey)!,
    }]);
  }
  expect(result.rows.map(({ allocation, effort }) => [
    effort.provider, effort.responseId, allocation.kind, effort.requested.nativeValue,
    effort.effective.outcome, effort.effective.nativeValue, effort.weight,
  ])).toEqual([
    ["antigravity", response.responseId, "unknown", "low", "unknown", null, 1],
    ["claude", response.responseId, "unknown", "adaptive", "unsupported", null, 1],
    ["codex", response.responseId, "shared", "high", "known", "low", 1],
    ["codex", retry.responseId, "exclusive", null, "conflict", null, 1],
  ]);
  expect(result.rows[0]!.allocation.evidence).toEqual([]);
  expect(result.rows[0]!.effort.requested.outcome).toBe("known");
  expect(result.rows[1]!.allocation.evidence.map(fact => fact.confidence)).toEqual(["inferred"]);
  expect(result.rows[2]!.allocation.evidence.flatMap(fact => fact.pr ? [fact.pr] : [])).toEqual([pr, late.pr]);
  expect(result.rows[2]!.allocation.request.origins).toEqual([turn, mirror]);
  for (const { rows } of [initial, result]) {
    expect(rows.map(({ allocation }) => allocation.request)).toEqual(requests);
    for (const category of ["uncachedInputTokens", "cachedInputTokens", "cacheCreationTokens", "outputTokens", "reasoningTokens"] as const) {
      const counts = rows.map(({ allocation }) => allocation.request[category]);
      expect(counts.reduce<number>((sum, count) => sum + (count ?? 0), 0))
        .toBe(groups.reduce((sum, group) => sum + group[category].known, 0));
      expect(counts.filter(count => count === null)).toHaveLength(
        groups.reduce((sum, group) => sum + group[category].unknownRequests, 0),
      );
    }
  }
  expect(projectDeliveryUsage(requests, attributionFacts, effortFacts)).toEqual(result);
  expect(projectDeliveryUsage(requests.toReversed(), attributionFacts.toReversed(), effortFacts.toReversed())).toEqual(result);
  expect(JSON.stringify([requests, attributionFacts, effortFacts])).toBe(before);
});

test("ignores effort facts with an incomplete origin match or a different model", () => {
  const { sessionId, turnId, ...base } = observation;
  const { requests } = reduceUsageRequests([
    { ...base, sessionId }, { ...base, turnId },
  ]);
  const empty = projectDeliveryUsage(requests, [], []);
  expect(empty.rows).toEqual([{
    allocation: { request: requests[0]!, kind: "unknown", evidence: [] },
    effort: {
      provider: "codex", ...response, model: observation.model, timestampMs: observation.timestampMs,
      origins: [{ machineId: turn.machineId, sessionId }, { machineId: turn.machineId, turnId }],
      weight: 1, evidence: [], requested: unknown, effective: unknown,
    },
  }]);
  expect(projectDeliveryUsage(requests, [], [
    { ...setting, source: "turn-setting", scope: turn },
    { ...confirmation, scope: turn },
  ])).toEqual(empty);
  expect(projectDeliveryUsage(requests, [], [
    { ...setting, model: "other" }, { ...confirmation, model: "other" },
  ])).toEqual(empty);
});

test("propagates reducer rejection and handles empty input", () => {
  const { requests } = reduceUsageRequests([observation]);
  expect(() => projectDeliveryUsage([...requests, ...requests], [], [])).toThrow(/^Invalid usage attribution input$/);
  expect(() => projectDeliveryUsage(requests, [{ ...attribution, scope: { sessionId: "session" } }], []))
    .toThrow(/^Invalid usage attribution input$/);
  expect(() => projectDeliveryUsage(requests, [], [{ ...setting, complexity: 0 }]))
    .toThrow(/^Invalid usage effort input$/);
  expect(projectDeliveryUsage([], [], [])).toEqual({ rows: [], unmatchedEventIds: [] });
  expect(projectDeliveryUsage([], [attribution], [setting])).toEqual({
    rows: [], unmatchedEventIds: [attribution.eventId],
  });
});
