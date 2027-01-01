import { expect, test } from "bun:test";
import type { RateEvidence } from "../src/usage-pricing";
import { buildUsageReport } from "../src/usage-report";
import { formatUsageReport } from "../src/usage-report-text";

const midnight = Date.parse("2026-06-08T00:00:00+02:00");
const cutoff = midnight + 5000;
const prior = midnight - 172800000;
const yesterday = midnight - 86400000;
const old = prior - 864000000;
const providers = ["codex", "claude", "antigravity"] as const;
const categories = ["input", "cacheRead", "cacheWrite", "output"] as const;
const rates = providers.flatMap(provider => categories.map(category => ({
  provider, model: "sample", category, source: "card", version: "first",
  effectiveFromMs: 0, effectiveUntilMs: cutoff, usdPerMillion: category === "input" ? "0.000001" : "1",
  extra: "PRIVATE",
})));

function request(id: string, timestampMs: number, provider = "codex") {
  return {
    provider, responseId: "PRIVATE-" + id, timestampMs, model: "sample",
    machineId: "west", sessionId: "PRIVATE-session", turnId: "PRIVATE-turn",
    uncachedInputTokens: 1, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0,
  };
}

function fact(row: { responseId: string; provider: string }, event = row.responseId) {
  return {
    eventId: "PRIVATE-" + event, provider: row.provider, scope: { responseId: row.responseId },
    runId: "PRIVATE-run", confidence: "verified", source: "ledger", project: "sample",
    ticket: "alpha", role: "author", stage: "writing",
  };
}

function render(observations: unknown[], facts: unknown[] = [], prices: RateEvidence[] = rates) {
  const report = buildUsageReport(cutoff, observations, facts, prices);
  const json = JSON.stringify(report);
  const parsed: typeof report = JSON.parse(json);
  const text = formatUsageReport(parsed);
  expect(parsed).toEqual(report);
  expect(text).toBe(formatUsageReport(report));
  expect(json + text).not.toMatch(/PRIVATE|responseId|sessionId|turnId|eventId|runId|origins|inferred/);
  return { ...parsed, text };
}

test("one snapshot preserves period-local evidence, exact charges and independent memberships", () => {
  const history = request("old", old);
  const previous = request("previous", prior);
  const shared = request("same", yesterday);
  const free = { ...request("same", yesterday + 1, "claude"), uncachedInputTokens: 0 };
  const today = { ...request("same", midnight, "antigravity"), outputTokens: 2, reasoningTokens: 1 };
  const conflict = { ...request("bad", yesterday + 2), model: "PRIVATE" };
  const observations = [
    history, previous, shared, { ...shared, machineId: "east" }, { ...shared, turnId: "PRIVATE-other" },
    free, today, request("last", cutoff - 1), request("excluded", cutoff), request("later", cutoff + 1),
    conflict, { ...conflict, timestampMs: cutoff + 2 }, { extra: "PRIVATE" },
  ];
  const pr = { repo: "org/code", number: 7, head: "a".repeat(40) };
  const linked = { ...fact(shared), pr };
  const facts = [
    fact(history), fact(previous), fact(today, "today"), linked, linked, { ...fact(shared, "repeat"), pr },
    { ...fact(shared, "second"), source: "entry", ticket: "beta", pr: { ...pr, head: "b".repeat(40) } },
    { ...fact(free, "guess"), confidence: "inferred", ticket: "PRIVATE", source: "PRIVATE" },
    fact(request("absent", old)), { ...fact(request("excluded", cutoff)), ticket: "PRIVATE" },
  ];
  const before = structuredClone({ observations, facts, rates });
  const report = render(observations, facts);
  expect({ observations, facts, rates }).toEqual(before);
  expect(render(observations.toReversed(), facts.toReversed(), rates.toReversed())).toEqual(report);
  const { completeDays, lifetime, text } = report;
  expect(report.diagnostics).toEqual({
    scope: "whole input", invalidObservationCount: 1, conflictingKeyCount: 1, unmatchedAttributionEventCount: 1,
  });
  expect(text).toContain("invalid observations=1 conflicting keys=1 unmatched attribution events=1");
  expect(completeDays.map(d => d.date)).toEqual([1, 2, 3, 4, 5, 6, 7].map(n => "2026-06-0" + n));
  expect(text).toContain(`2026-06-06 prior day [${prior},${yesterday}) requests=1 known USD=0.000000000001 total USD=0.000000000001\n`
    + `2026-06-07 yesterday [${yesterday},${midnight}) requests=2 known USD=0.000000000001 total USD=0.000000000001`);
  expect(report.today).toMatchObject({ startMs: midnight, endExclusiveMs: cutoff, date: "2026-06-08" });
  expect(report.today.rows.map(r => r.timestampMs)).toEqual([midnight, cutoff - 1]);
  expect(lifetime.endExclusiveMs).toBe(cutoff);
  expect(lifetime).not.toHaveProperty("startMs");
  expect(lifetime.all).toMatchObject({ requestCount: 6, totalUsd: "0.000002000005", reasoningTokens: { known: 1 } });
  expect(lifetime.exclusive).toMatchObject({ requestCount: 3, totalUsd: "0.000002000003" });
  expect(lifetime.shared).toMatchObject({ requestCount: 1, totalUsd: "0.000000000001" });
  expect(lifetime.unknown).toMatchObject({ requestCount: 2, totalUsd: "0.000000000001" });
  expect(text).toContain(`Lifetime (supplied history only) before ${cutoff} requests=6 known USD=0.000002000005 total USD=0.000002000005`);
  expect(lifetime.tickets[0]!.rowIndexes.map(i => lifetime.rows[i]!.timestampMs).sort((a, b) => a - b))
    .toEqual([old, prior, yesterday, midnight]);
  expect(lifetime.tickets[0]!.summary.totalUsd).toBe("0.000002000004");
  const day = completeDays[6]!;
  expect(day.rows[1]).toMatchObject({
    provider: "codex", kind: "shared", machineIds: ["east", "west"], verifiedSources: ["entry", "ledger"],
    price: { totalUsd: "0.000000000001", categories: { input: { evidence: { usdPerMillion: "0.000001" } } } },
  });
  expect(day.tickets.map(t => t.ticket)).toEqual(["alpha", "beta"]);
  expect(day.prs).toHaveLength(1);
  expect(day.prs[0]!.heads.map(h => h.head)).toEqual([pr.head, "b".repeat(40)]);
  for (const group of [...day.tickets, ...day.prs, ...day.prs[0]!.heads, ...day.lifecycle]) {
    expect(group.rowIndexes).toEqual([1]);
    expect(group.summary).toEqual(day.shared);
  }
  for (const group of Object.values(day.unlinked)) {
    expect(group.rowIndexes).toEqual([0]);
    expect(group.summary.totalUsd).toBe("0");
  }
  expect(text).toContain('PR "org/code" #7 requests=1 known USD=0.000000000001 total USD=0.000000000001 rows=[1] (includes shared)');
  expect(text).toContain('Ticket "sample" "beta" requests=1');
  expect(text).toContain("Unlinked prs requests=1 known USD=0 total USD=0 rows=[0]");
  expect(text).toContain('verified sources=["entry","ledger"]');
  expect(text).toContain('input known tokens=1 USD=0.000000000001 rate="card" "first"');
  function memberships(p: typeof lifetime | typeof report.today, index: number) {
    const includes = (g: { rowIndexes: number[] }) => g.rowIndexes.includes(index);
    return {
      tickets: p.tickets.filter(includes).map(t => [t.project, t.ticket]),
      prs: p.prs.filter(includes).map(pr => [pr.repo, pr.number, pr.heads.filter(includes).map(h => h.head)]),
      lifecycle: p.lifecycle.filter(includes).map(g => [g.role, g.stage]),
      unlinked: Object.entries(p.unlinked).filter(([, group]) => includes(group)).map(([key]) => key),
    };
  }
  for (const p of [...completeDays, report.today, lifetime]) {
    expect(p.groupedViewsAdditive).toBe(false);
    expect(p.all.requestCount).toBe(p.exclusive.requestCount + p.shared.requestCount + p.unknown.requestCount);
    for (const [i, row] of p.rows.entries()) {
      const j = lifetime.rows.findIndex(r => r.timestampMs === row.timestampMs);
      expect(lifetime.rows[j]).toEqual(row);
      expect(memberships(p, i)).toEqual(memberships(lifetime, j));
    }
    for (const g of [...p.tickets, ...p.prs, ...p.prs.flatMap(pr => pr.heads), ...p.lifecycle, ...Object.values(p.unlinked)]) {
      expect(new Set(g.rowIndexes).size).toBe(g.summary.requestCount);
      for (const i of g.rowIndexes) expect(p.rows[i]).toBeDefined();
    }
  }
});

test("empty, rejected and quarantined inputs keep the cutoff and explain unknown totals", () => {
  const row = request("one", midnight);
  const cases: [unknown[], number, number][] = [
    [[], 0, 0], [[{ extra: "PRIVATE" }], 1, 0],
    [[row, { ...row, outputTokens: 1 }], 0, 1], [[row, { ...row, extra: "PRIVATE" }], 1, 1],
  ];
  for (const [rows, invalid, conflicts] of cases) {
    const { text, today, lifetime } = render(rows);
    expect(today.endExclusiveMs).toBe(cutoff);
    expect(lifetime.all.totalUsd).toBeNull();
    expect(text).toContain(`invalid observations=${invalid} conflicting keys=${conflicts}`);
    expect(text).toContain(`today [${midnight},${cutoff}) requests=0 known USD=0 total USD=unknown (no accepted observations — see whole-input diagnostics)`);
  }
  const zero = render([{ ...row, uncachedInputTokens: 0 }]);
  expect(zero.today.all.totalUsd).toBe("0");
  expect(zero.text.split("Details •").slice(1).join("")).not.toContain("no accepted observations");
  expect(zero.text).toContain(`today [${midnight},${cutoff}) requests=1 known USD=0 total USD=0`);
});

test("unknown counts and incomplete pricing retain the exact known part and escape labels", () => {
  const row = { ...request("gap", midnight), cachedInputTokens: null, machineId: "a\u202eb" };
  const input = { ...rates[0]!, source: "a\x1b[31m\nb", version: "x\u009by" };
  const output = rates[3]!;
  const { today, text } = render([row], [{ ...fact(row), ticket: "a\u2028b" }],
    [input, output, { ...output, version: "other" }]);
  expect(today.all).toMatchObject({
    knownSubtotalUsd: "0.000000000001", totalUsd: null, cachedInputTokens: { known: 0, unknownRequests: 1 },
  });
  expect(Object.values(today.rows[0]!.price.categories).map(c => c.status))
    .toEqual(["known", "missing-count", "missing-rate", "ambiguous-rate"]);
  expect(text).toContain("known USD=0.000000000001 total USD=unknown");
  expect(text).toContain("cacheRead=0/1");
  for (const gap of ["cacheRead missing-count", "cacheWrite missing-rate", "output ambiguous-rate"]) expect(text).toContain(gap);
  for (const control of "\x1b\u009b\u202e\u2028") expect(text).not.toContain(control);
  expect(text).toContain("a\\u001b[31m\\nb");
});

test("invalid snapshots propagate existing failures", () => {
  const row = request("one", midnight);
  expect(() => buildUsageReport(NaN, [], [], [])).toThrow(RangeError);
  expect(() => render([row], [{ ...fact(row), extra: "PRIVATE" }])).toThrow("Invalid usage attribution input");
  expect(() => render([row, { ...request("huge", old, "claude"), outputTokens: Number.MAX_SAFE_INTEGER },
    { ...request("more", prior), outputTokens: 1 }])).toThrow("Unsafe token subtotal");
});
