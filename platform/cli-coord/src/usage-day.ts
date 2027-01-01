import type { attributeUsageRequests } from "./usage-attribution";
import { priceUsage, type RateEvidence } from "./usage-pricing";

type Allocation = ReturnType<typeof attributeUsageRequests>["allocations"][number];
type Row = { allocation: Allocation; price: ReturnType<typeof priceUsage> };

function bounds(day: string) {
  if (typeof day !== "string" || !/^20\d\d-\d\d-\d\d$/.test(day)) throw new Error("Invalid usage day");
  const midnight = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) {
    throw new Error("Invalid usage day");
  }
  // Johannesburg stays two hours ahead of UTC throughout the supported century.
  const startMs = midnight - 2 * 60 * 60 * 1000;
  return { startMs, endMs: startMs + 86_400_000 };
}

function summarize(rows: readonly Row[]) {
  function tokens(category: "uncachedInputTokens" | "cachedInputTokens" | "cacheCreationTokens" | "outputTokens" | "reasoningTokens") {
    let known = 0;
    let unknownRequests = 0;
    for (const { allocation } of rows) {
      const count = allocation.request[category];
      if (count === null) unknownRequests++;
      else known += count;
    }
    if (!Number.isSafeInteger(known)) throw new RangeError("Unsafe token subtotal");
    return { known, unknownRequests };
  }

  // Sum the priced categories only. Reasoning is already included in output.
  let trillionths = 0n;
  for (const { price } of rows) {
    const [whole, fraction = ""] = price.knownSubtotalUsd.split(".");
    trillionths += BigInt(whole + fraction.padEnd(12, "0"));
  }
  const digits = trillionths.toString().padStart(13, "0");
  const fraction = digits.slice(-12).replace(/0+$/, "");
  const knownSubtotalUsd = digits.slice(0, -12) + (fraction ? "." + fraction : "");
  return {
    requestCount: rows.length,
    uncachedInputTokens: tokens("uncachedInputTokens"),
    cachedInputTokens: tokens("cachedInputTokens"),
    cacheCreationTokens: tokens("cacheCreationTokens"),
    outputTokens: tokens("outputTokens"),
    reasoningTokens: tokens("reasoningTokens"),
    knownSubtotalUsd,
    totalUsd: rows.length && rows.every(row => row.price.totalUsd !== null) ? knownSubtotalUsd : null,
  };
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Partial API-equivalent costs for supplied accepted allocations and verified rates only. */
export function projectUsageDay(day: string, allocations: readonly Allocation[], rates: readonly RateEvidence[]) {
  const { startMs, endMs } = bounds(day);
  return { day, startMs, endMs, ...projectUsage(allocations, rates, timestampMs => timestampMs >= startMs && timestampMs < endMs) };
}

/** Partial usage before the cutoff, using the caller's supplied allocations and rates. */
export function projectUsageLifetime(observedAtMs: number, allocations: readonly Allocation[], rates: readonly RateEvidence[]) {
  if (!Number.isSafeInteger(observedAtMs) || observedAtMs < 0) {
    throw new RangeError("Invalid usage lifetime observation");
  }
  return { observedAtMs, ...projectUsage(allocations, rates, timestampMs => timestampMs < observedAtMs) };
}

function projectUsage(
  allocations: readonly Allocation[],
  rates: readonly RateEvidence[],
  includesTimestamp: (timestampMs: number) => boolean,
) {
  const seen = new Set<string>();
  const selected = allocations.filter(({ request }) => {
    const { provider, responseId, timestampMs } = request;
    const key = JSON.stringify([provider, responseId]);
    if (seen.has(key)) throw new Error("Duplicate usage request");
    seen.add(key);
    return includesTimestamp(timestampMs);
  });
  selected.sort(({ request: a }, { request: b }) => compare(a.provider, b.provider) || compare(a.responseId, b.responseId));
  const rows = selected.map(allocation => ({ allocation, price: priceUsage(allocation.request, rates) }));
  return {
    coverage: "partial" as const, rows,
    all: summarize(rows),
    exclusive: summarize(rows.filter(row => row.allocation.kind === "exclusive")),
    shared: summarize(rows.filter(row => row.allocation.kind === "shared")),
    unknown: summarize(rows.filter(row => row.allocation.kind === "unknown")),
  };
}

export { summarize as summarizeUsageRows };
