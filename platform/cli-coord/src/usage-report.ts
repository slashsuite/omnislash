import { attributeUsageRequests } from "./usage-attribution";
import { projectUsageLifetime, summarizeUsageRows } from "./usage-day";
import { reduceUsageRequests } from "./usage-requests";
import { indexUsageLifetime } from "./usage-views";
import { projectUsageWindow } from "./usage-window";

type Window = ReturnType<typeof projectUsageWindow>;
type Day = Window["today"];
type Index = Day["index"] | ReturnType<typeof indexUsageLifetime>;

function period(index: Index) {
  const { rows, all, exclusive, shared, unknown } = "day" in index ? index.day : index.lifetime;
  const { groupedViewsAdditive, tickets, prs, lifecycle, unlinked } = index;

  // The index already deduplicates each membership, including PRs across heads.
  function membership<T extends { rowIndexes: number[] }>(group: T) {
    return { ...group, summary: summarizeUsageRows(group.rowIndexes.map(i => rows[i]!)) };
  }

  return {
    all, exclusive, shared, unknown, groupedViewsAdditive,
    tickets: tickets.map(membership),
    prs: prs.map(({ heads, ...pr }) => ({ ...membership(pr), heads: heads.map(membership) })),
    lifecycle: lifecycle.map(membership),
    unlinked: {
      tickets: membership({ rowIndexes: unlinked.tickets }),
      prs: membership({ rowIndexes: unlinked.prs }),
      lifecycle: membership({ rowIndexes: unlinked.lifecycle }),
    },
    rows: rows.map(({ allocation: { request, kind, evidence }, price }) => ({
      provider: request.provider,
      model: request.model,
      timestampMs: request.timestampMs,
      machineIds: [...new Set(request.origins.map(origin => origin.machineId))].sort(),
      kind,
      price,
      reasoningTokens: request.reasoningTokens,
      verifiedSources: [...new Set(evidence.filter(f => f.confidence === "verified").map(f => f.source))].sort(),
    })),
  };
}

function day({ startMs, endExclusiveMs, index }: Day, label: "complete" | "prior day" | "yesterday" | "today") {
  return { date: index.day.day, label, startMs, endExclusiveMs, ...period(index) };
}

/** The caller supplies one snapshot of sanitized metadata, including attribution and rate evidence. */
export function buildUsageReport(
  observedAtMs: number,
  observations: Parameters<typeof reduceUsageRequests>[0],
  attributionFacts: Parameters<typeof attributeUsageRequests>[1],
  rates: Parameters<typeof projectUsageWindow>[2],
) {
  const { requests, conflicts, invalidObservationCount } = reduceUsageRequests(observations);
  const { allocations, unmatchedEventIds } = attributeUsageRequests(requests, attributionFacts);
  const { coverage, timeZone, completeDays, today } = projectUsageWindow(observedAtMs, allocations, rates);
  const lifetime = indexUsageLifetime(projectUsageLifetime(observedAtMs, allocations, rates));

  return {
    coverage, timeZone, observedAtMs,
    diagnostics: {
      scope: "whole input",
      invalidObservationCount,
      conflictingKeyCount: conflicts.length,
      unmatchedAttributionEventCount: unmatchedEventIds.length,
    },
    collectionFreshness: "unknown",
    collectionCompleteness: "unknown",
    completeDays: completeDays.map((entry, i) => day(entry,
      i === completeDays.length - 1 ? "yesterday" : i === completeDays.length - 2 ? "prior day" : "complete")),
    today: day(today, "today"),
    lifetime: { scope: "supplied history only", endExclusiveMs: observedAtMs, ...period(lifetime) },
  } as const;
}
