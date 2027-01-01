import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { attributeUsageRequests } from "../src/usage-attribution";
import { usageLedger, type UsageObservation } from "../src/usage-ledger";
import { reduceUsageRequests } from "../src/usage-requests";

const turn = { machineId: "desk", sessionId: "session", turnId: "turn" };
const observation: UsageObservation = {
  ...turn, provider: "codex", responseId: "one", model: "sample", timestampMs: 1,
  uncachedInputTokens: 2, cachedInputTokens: 0, cacheCreationTokens: null, outputTokens: 5, reasoningTokens: 3,
};
const fact = {
  eventId: "first", provider: "codex", scope: { responseId: "one" }, confidence: "verified",
  source: "fixture", project: "alpha", ticket: "one", role: "author", stage: "plan",
} as const;
const pr = { repo: "example/repo", number: 1, head: "a".repeat(40) };
const single = reduceUsageRequests([observation]).requests;

test("shared planning and a retry conserve every accepted key and token category", () => {
  using db = new Database(":memory:");
  const ledger = usageLedger(db);
  const conflict = { ...observation, responseId: "conflict" };
  const batch = { producerId: "local", sequence: 1, capturedAtMs: 3, sourceVersion: "v" };
  ledger.append({ ...batch, machineId: "desk", observations: [
    observation, { ...observation, responseId: "retry", timestampMs: 2, cachedInputTokens: null },
    { ...observation, provider: "claude", reasoningTokens: null, cacheCreationTokens: 4 },
    { ...observation, provider: "antigravity", outputTokens: null, reasoningTokens: null, uncachedInputTokens: null },
    { ...observation, responseId: null }, conflict, { ...conflict, outputTokens: 6 },
  ] });
  ledger.append({ ...batch, machineId: "mirror", observations: [{ ...observation, machineId: "mirror" }] });
  const { keyed, unresolved } = ledger.reconcile();
  expect(unresolved).toHaveLength(1);
  expect(keyed.conflicts).toEqual([{ provider: "codex", responseId: "conflict" }]);
  const facts = [
    { ...fact, eventId: "second", scope: turn, ticket: "two" }, { ...fact, scope: turn },
    { ...fact, eventId: "mirror", scope: { ...turn, machineId: "mirror" } },
    { ...fact, eventId: "guess", provider: "claude", confidence: "inferred" },
    { ...fact, eventId: "missing", scope: { responseId: "conflict" } },
    { ...fact, eventId: "absent", scope: { responseId: "One" } },
  ];
  const before = JSON.stringify([keyed.requests, facts]);
  const result = attributeUsageRequests(keyed.requests, facts);
  expect(attributeUsageRequests(keyed.requests.toReversed(), facts.toReversed())).toEqual(result);
  expect(JSON.stringify([keyed.requests, facts])).toBe(before);
  expect(result.unmatchedEventIds).toEqual(["absent", "missing"]);
  expect(result.allocations.map(({ request, kind, evidence }) =>
    [request.provider, request.responseId, kind, evidence.map(e => e.eventId)])).toEqual([
    ["antigravity", "one", "unknown", []],
    ["claude", "one", "unknown", ["guess"]],
    ["codex", "one", "shared", ["first", "mirror", "second"]],
    ["codex", "retry", "shared", ["first", "second"]],
  ]);
  expect(result.allocations[1]?.evidence[0]?.confidence).toBe("inferred");

  const late = attributeUsageRequests(keyed.requests, [...facts, { ...fact, provider: "claude", eventId: "late" }]);
  const combined = ["exclusive", "shared", "unknown"].flatMap(kind => late.allocations.filter(a => a.kind === kind));
  expect(combined.map(a => a.kind)).toEqual(["exclusive", "shared", "shared", "unknown"]);
  expect(late.allocations.map(a => a.request)).toEqual(keyed.requests);
  for (const category of ["uncachedInputTokens", "cachedInputTokens", "cacheCreationTokens", "outputTokens", "reasoningTokens"] as const) {
    const counts = combined.map(a => a.request[category]);
    expect(counts.reduce<number>((sum, n) => sum + (n ?? 0), 0))
      .toBe(keyed.groups.reduce((sum, group) => sum + group[category].known, 0));
    expect(counts.filter(n => n === null).length)
      .toBe(keyed.groups.reduce((sum, group) => sum + group[category].unknownRequests, 0));
  }
});

test("turn components cannot be borrowed from other origins or partial sightings", () => {
  const { turnId: _, ...partial } = observation;
  const { requests } = reduceUsageRequests([
    partial, { ...observation, sessionId: "other" }, { ...observation, machineId: "elsewhere" },
  ]);
  expect(attributeUsageRequests(requests, [{ ...fact, scope: turn }])).toEqual({
    allocations: [{ request: requests[0]!, kind: "unknown", evidence: [] }], unmatchedEventIds: ["first"],
  });
  expect(() => attributeUsageRequests([...requests, ...requests], [])).toThrow("Invalid usage attribution input");
});

test("reopening and replacing a late PR head retain provenance on one ticket", () => {
  const reopened = { ...fact, eventId: "reopened", stage: "edit", runId: "next" };
  const late = { ...fact, eventId: "late", role: "observer", stage: "check", pr };
  const replacement = { ...late, eventId: "replacement", pr: { ...pr, head: "b".repeat(40) } };
  const reordered = Object.fromEntries(Object.entries({ ...late, pr: { head: pr.head, number: 1, repo: pr.repo } }).reverse());
  const guess = { ...fact, eventId: "guess", ticket: "two", confidence: "inferred" } as const;
  const facts = [reopened, fact, replacement, late, reordered, guess];
  expect(attributeUsageRequests(single, [fact]).allocations[0]?.kind).toBe("exclusive");
  expect(attributeUsageRequests(single, facts).allocations).toEqual([
    { request: single[0]!, kind: "exclusive", evidence: [fact, guess, late, reopened, replacement] },
  ]);
  expect(attributeUsageRequests(single, [...facts, { ...fact, eventId: "other", project: "beta" }])
    .allocations[0]?.kind).toBe("shared");
  for (const change of [{ ticket: "two" }, { confidence: "inferred" }, { pr: replacement.pr }, { scope: turn }]) {
    expect(() => attributeUsageRequests([], [late, { ...late, ...change }])).toThrow("Invalid usage attribution input");
  }
});

test("malformed evidence fails atomically without reading accessors or revealing rejected fields", () => {
  const marker = "private-fixture";
  let read = false;
  const accessor = { ...fact, get role() { read = true; throw new Error(marker); } };
  const invalid = [
    null, [], Object.create(fact), accessor, Object.defineProperty({ ...fact }, "hidden", { value: marker }),
    { ...fact, scope: Object.assign(Object.setPrototypeOf(new Map([["payload", accessor]]), null), fact.scope) },
    { ...fact, scope: Object.assign(Object.setPrototypeOf(new URL("https://example.org"), null), fact.scope) },
    { ...fact, [Symbol(marker)]: marker }, { ...fact, payload: marker },
    new Proxy(fact, { ownKeys() { throw new Error(marker); } }),
    ...["eventId", "source", "project", "ticket", "role", "stage", "runId"].map(key => ({ ...fact, [key]: " " })),
    { ...fact, provider: marker }, { ...fact, confidence: marker }, { ...fact, runId: undefined },
    ...[{ sessionId: "session" }, { ...turn, ...fact.scope }, { ...turn, turnId: "" },
      { ...turn, payload: marker }, { responseId: "\n" }].map(scope => ({ ...fact, scope })),
    ...[{ repo: "" }, { number: 0 }, { number: 1.5 }, { number: 2 ** 53 }, { head: "A".repeat(40) },
      { head: "abc" }, { payload: marker }].map(change => ({ ...fact, pr: { ...pr, ...change } })),
    { ...fact, pr: { repo: pr.repo, number: 1 } },
  ];
  for (const row of invalid) {
    expect(() => attributeUsageRequests(single, [{ ...fact, eventId: "valid" }, row]))
      .toThrow(/^Invalid usage attribution input$/);
  }
  expect(read).toBe(false);
});
