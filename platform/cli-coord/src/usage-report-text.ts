import type { buildUsageReport } from "./usage-report";

type Report = ReturnType<typeof buildUsageReport>;
type Period = Report["lifetime"] | Report["today"];
type Summary = Period["all"];

function label(value: string) {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    char => "\\u{" + char.codePointAt(0)!.toString(16) + "}");
}

function cost({ requestCount, knownSubtotalUsd, totalUsd }: Summary) {
  return `requests=${requestCount} known USD=${knownSubtotalUsd} total USD=${totalUsd ?? "unknown"}`;
}

function periodCost({ all }: Period) {
  return cost(all) + (all.requestCount === 0 ? " (no accepted observations — see whole-input diagnostics)" : "");
}

function tokens(summary: Summary) {
  function count({ known, unknownRequests }: Summary["outputTokens"]) {
    return `${known}/${unknownRequests}`;
  }
  return [
    `input=${count(summary.uncachedInputTokens)}`, `cacheRead=${count(summary.cachedInputTokens)}`,
    `cacheWrite=${count(summary.cacheCreationTokens)}`, `output=${count(summary.outputTokens)}`,
    `reasoning=${count(summary.reasoningTokens)}`,
  ].join(" ");
}

function details(lines: string[], period: Period) {
  if (!period.all.requestCount) return;
  lines.push("", "Details • " + ("date" in period ? period.date : "lifetime"));
  for (const name of ["all", "exclusive", "shared", "unknown"] as const) {
    lines.push(`  ${name} ${cost(period[name])} | ${tokens(period[name])}`);
  }

  function group(key: string, { summary, rowIndexes }: Period["unlinked"]["tickets"]) {
    const shared = rowIndexes.some(i => period.rows[i]!.kind === "shared");
    lines.push(`  ${key} ${cost(summary)} rows=[${rowIndexes.join(",")}]${shared ? " (includes shared)" : ""}`);
  }
  for (const entry of period.tickets) group(`Ticket ${label(entry.project)} ${label(entry.ticket)}`, entry);
  for (const pr of period.prs) {
    const key = `PR ${label(pr.repo)} #${pr.number}`;
    group(key, pr);
    for (const head of pr.heads) group(`${key} head ${label(head.head)}`, head);
  }
  for (const entry of period.lifecycle) group(`Lifecycle ${label(entry.role)} ${label(entry.stage)}`, entry);
  for (const [dimension, entry] of Object.entries(period.unlinked)) group(`Unlinked ${dimension}`, entry);

  for (const [i, row] of period.rows.entries()) {
    lines.push(`  [${i}] ${row.kind} ${row.timestampMs} ${row.provider} ${label(row.model)}`
      + ` machines=[${row.machineIds.map(label).join(",")}] verified sources=[${row.verifiedSources.map(label).join(",")}]`
      + ` reasoning=${row.reasoningTokens ?? "unknown"}`);
    for (const [category, { status, tokens, costUsd, evidence }] of Object.entries(row.price.categories)) {
      const rate = evidence
        ? `${label(evidence.source)} ${label(evidence.version)} [${evidence.effectiveFromMs},${evidence.effectiveUntilMs}) USD/million=${evidence.usdPerMillion ?? "unknown"}`
        : "unknown";
      lines.push(`    ${category} ${status} tokens=${tokens ?? "unknown"} USD=${costUsd ?? "unknown"} rate=${rate}`);
    }
  }
}

export function formatUsageReport(report: Report) {
  const { diagnostics: d, lifetime } = report;
  const days = [...report.completeDays, report.today];
  const lines = [
    `API equivalents • coverage=${report.coverage} • ${report.timeZone} • exclusive cutoff ms=${report.observedAtMs}`,
    `Collection freshness=${report.collectionFreshness} completeness=${report.collectionCompleteness}. Totals cover observed rows only.`,
    `Whole-input diagnostics (may overlap) invalid observations=${d.invalidObservationCount} conflicting keys=${d.conflictingKeyCount} unmatched attribution events=${d.unmatchedAttributionEventCount}`,
    "Views overlap. Do not add groups, heads or periods to lifetime. Shared charges appear in full. Machine sightings are not charges.",
    "Tokens show known count/unknown requests. Reasoning is included in output. Row references are local to each period.",
    "",
    ...days.map(p => `${p.date} ${p.label} [${p.startMs},${p.endExclusiveMs}) ${periodCost(p)}`),
    `Lifetime (${lifetime.scope}) before ${lifetime.endExclusiveMs} ${periodCost(lifetime)}`,
  ];
  for (const period of [...days, lifetime]) details(lines, period);
  return lines.join("\n");
}
