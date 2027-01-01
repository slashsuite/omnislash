import { expect, test } from "bun:test";
import { attributeUsageRequests } from "../src/usage-attribution";
import { projectUsageDay } from "../src/usage-day";
import type { UsageObservation } from "../src/usage-ledger";
import type { RateEvidence } from "../src/usage-pricing";
import { reduceUsageRequests } from "../src/usage-requests";
import { indexUsageDay } from "../src/usage-views";

const date = "2026-12-31";
const start = Date.UTC(2026, 11, 30, 22);
const end = start + 86_400_000;
const sample: UsageObservation = {
  machineId: "desk", provider: "codex", model: "sample", responseId: "common", timestampMs: start,
  uncachedInputTokens: 1, cachedInputTokens: 2, cacheCreationTokens: 3, outputTokens: 5, reasoningTokens: 4,
};
const observations: UsageObservation[] = [
  { ...sample, sessionId: "session", turnId: "turn" },
  { ...sample, machineId: "mirror", sessionId: "session", turnId: "turn" },
  { ...sample, provider: "antigravity" },
  { ...sample, provider: "claude", cachedInputTokens: null, reasoningTokens: null },
  { ...sample, responseId: "unlinked" },
  { ...sample, responseId: "no-pr" },
  { ...sample, responseId: "before", timestampMs: start - 1 },
  { ...sample, responseId: "after", timestampMs: end },
];
const headA = "a".repeat(40);
const headB = "b".repeat(40);
const prOne = { repo: "Z/project", number: 2, head: headA };
const prTwo = { repo: "z/project", number: 2, head: headA };
const fact = {
  provider: "codex", scope: { responseId: "common" }, confidence: "verified",
  source: "fixture", project: "p", ticket: "q|r", role: "work", stage: "planning",
};
const facts = [
  { ...fact, eventId: "one", scope: { machineId: "desk", sessionId: "session", turnId: "turn" }, pr: prOne },
  { ...fact, eventId: "two", scope: { machineId: "mirror", sessionId: "session", turnId: "turn" },
    project: "p|q", ticket: "r", role: "work", stage: "building", pr: prTwo },
  { ...fact, eventId: "three", pr: prOne },
  { ...fact, eventId: "four", stage: "review", pr: prOne },
  { ...fact, eventId: "five", pr: { ...prOne, head: headB } },
  { ...fact, eventId: "six", provider: "antigravity", pr: prOne },
  { ...fact, eventId: "seven", provider: "antigravity", pr: { ...prOne, number: 10 } },
  { ...fact, eventId: "eight", provider: "claude", confidence: "inferred", pr: prOne },
  { ...fact, eventId: "nine", scope: { responseId: "no-pr" } },
  { ...fact, eventId: "ten", scope: { responseId: "no-pr" }, confidence: "inferred", pr: prTwo },
  { ...fact, eventId: "eleven", scope: { responseId: "before" }, ticket: "excluded", pr: prTwo },
  { ...fact, eventId: "twelve", scope: { responseId: "after" }, ticket: "excluded", pr: prTwo },
  { ...fact, eventId: "thirteen", role: "r", stage: "s|t" },
  { ...fact, eventId: "fourteen", role: "r|s", stage: "t" },
];
const rateKeys: Pick<RateEvidence, "provider" | "category">[] = [
  { provider: "codex", category: "input" },
  { provider: "codex", category: "cacheRead" },
  { provider: "codex", category: "cacheWrite" },
  { provider: "codex", category: "output" },
  { provider: "claude", category: "output" },
];
const rates: RateEvidence[] = rateKeys.map(({ provider, category }) => ({
  provider, category, model: "sample", source: "fixture", version: "first",
  effectiveFromMs: start, effectiveUntilMs: end, usdPerMillion: "1000000",
}));

function project(evidence: readonly unknown[]) {
  const { requests } = reduceUsageRequests(observations);
  return projectUsageDay(date, attributeUsageRequests(requests, evidence).allocations, rates);
}

test("indexes verified memberships in tuple order while retaining the original attribution facts", () => {
  const day = project(facts);
  const before = structuredClone(day);
  const views = indexUsageDay(day);
  expect(views.day).toBe(day);
  expect(day).toEqual(before);
  expect(views.groupedViewsAdditive).toBe(false);
  const shuffled = project(facts.toReversed());
  for (const { allocation } of shuffled.rows) allocation.evidence.reverse();
  expect(indexUsageDay(shuffled)).toEqual({ ...views, day: shuffled });
  expect(day.rows.map(({ allocation: { request } }) => [request.provider, request.responseId])).toEqual([
    ["antigravity", "common"], ["claude", "common"], ["codex", "common"], ["codex", "no-pr"], ["codex", "unlinked"],
  ]);

  expect(views.tickets).toEqual([
    { project: "p", ticket: "q|r", rowIndexes: [0, 2, 3] },
    { project: "p|q", ticket: "r", rowIndexes: [2] },
  ]);
  expect(views.prs).toEqual([
    { repo: prOne.repo, number: 2, rowIndexes: [0, 2],
      heads: [{ head: headA, rowIndexes: [0, 2] }, { head: headB, rowIndexes: [2] }] },
    { repo: prOne.repo, number: 10, rowIndexes: [0], heads: [{ head: headA, rowIndexes: [0] }] },
    { repo: prTwo.repo, number: 2, rowIndexes: [2], heads: [{ head: headA, rowIndexes: [2] }] },
  ]);
  expect(views.lifecycle).toEqual([
    { role: "r", stage: "s|t", rowIndexes: [2] },
    { role: "r|s", stage: "t", rowIndexes: [2] },
    { role: "work", stage: "building", rowIndexes: [2] },
    { role: "work", stage: "planning", rowIndexes: [0, 2, 3] },
    { role: "work", stage: "review", rowIndexes: [2] },
  ]);
  expect(views.unlinked).toEqual({ tickets: [1, 4], prs: [1, 3, 4], lifecycle: [1, 4] });

  expect(views.day.rows[1]!.allocation.evidence.map(e => e.confidence)).toEqual(["inferred"]);
  expect(views.day.rows[4]!.allocation.evidence).toEqual([]);
  const { request, evidence, kind } = views.day.rows[2]!.allocation;
  expect(request.origins.map(origin => origin.machineId)).toEqual(["desk", "mirror"]);
  expect(kind).toBe("shared");
  const verified = evidence.filter(e => e.confidence === "verified");
  const ticketA = verified.filter(e => e.project === "p" && e.ticket === "q|r");
  const ticketB = verified.filter(e => e.project === "p|q" && e.ticket === "r");
  expect(ticketA.some(e => e.role === "work" && e.stage === "planning" && e.pr?.repo === prOne.repo && e.pr.number === prOne.number)).toBe(true);
  expect(ticketB.some(e => e.role === "work" && e.stage === "building" && e.pr?.repo === prTwo.repo && e.pr.number === prTwo.number)).toBe(true);
  expect(ticketA.some(e => e.role === "work" && e.stage === "building")).toBe(false);
  expect(ticketA.some(e => e.pr?.repo === prTwo.repo && e.pr.number === prTwo.number)).toBe(false);
});

test("distinct references in every dimension conserve the projection's counts and costs", () => {
  const { day, tickets, prs, lifecycle, unlinked } = indexUsageDay(project(facts));
  expect(day.coverage).toBe("partial");
  expect(day.all.totalUsd).toBeNull();
  expect(day.all.knownSubtotalUsd).toBe("38");
  expect(day.shared).toMatchObject({ requestCount: 1, totalUsd: "11", reasoningTokens: { known: 4, unknownRequests: 0 } });
  expect(day.unknown).toMatchObject({
    requestCount: 2, cachedInputTokens: { known: 2, unknownRequests: 1 },
    reasoningTokens: { known: 4, unknownRequests: 1 },
  });
  expect(day.rows[0]!.price.categories.output.status).toBe("missing-rate");
  expect(day.rows[1]!.price.categories.cacheRead.status).toBe("missing-count");
  expect(day.rows[2]!.price.categories.output).toMatchObject({ tokens: 5, costUsd: "5" });

  const categories = [
    "uncachedInputTokens", "cachedInputTokens", "cacheCreationTokens", "outputTokens", "reasoningTokens",
  ] as const;
  for (const [groups, unlinkedRows] of [
    [tickets, unlinked.tickets], [prs, unlinked.prs], [lifecycle, unlinked.lifecycle],
    [prs.flatMap(pr => pr.heads), unlinked.prs],
  ] as const) {
    for (const { rowIndexes } of groups) {
      expect(rowIndexes).toEqual([...new Set(rowIndexes)].sort((a, b) => a - b));
      expect(rowIndexes.some(index => unlinkedRows.includes(index))).toBe(false);
    }
    const indexes = [...new Set([...groups.flatMap(group => group.rowIndexes), ...unlinkedRows])].sort((a, b) => a - b);
    expect(indexes).toEqual(day.rows.map((_, index) => index));
    const rows = indexes.map(index => day.rows[index]!);
    for (const kind of ["all", "exclusive", "shared", "unknown"] as const) {
      const selected = rows.filter(row => kind === "all" || row.allocation.kind === kind);
      expect(selected).toHaveLength(day[kind].requestCount);
      // Fixture rates produce whole-dollar subtotals.
      expect(selected.reduce((total, row) => total + BigInt(row.price.knownSubtotalUsd), 0n))
        .toBe(BigInt(day[kind].knownSubtotalUsd));
      for (const category of categories) {
        const counts = selected.map(row => row.allocation.request[category]);
        expect(day[kind][category]).toEqual({
          known: counts.reduce<number>((sum, count) => sum + (count ?? 0), 0),
          unknownRequests: counts.filter(count => count === null).length,
        });
      }
    }
  }
});

test("an empty day has no memberships and is explicitly non-additive", () => {
  const day = projectUsageDay(date, [], []);
  const views = indexUsageDay(day);
  expect(views.day).toBe(day);
  expect(views).toEqual({
    day, groupedViewsAdditive: false, tickets: [], prs: [], lifecycle: [],
    unlinked: { tickets: [], prs: [], lifecycle: [] },
  });
});
