type Fields = Record<string, unknown>;
const tokenKeys = [
  "uncachedInputTokens", "cachedInputTokens", "cacheCreationTokens", "outputTokens", "reasoningTokens",
] as const;
const costKeys = ["input", "cacheRead", "cacheWrite", "output"] as const;
type Counts = Record<typeof tokenKeys[number], number>;
type Costs = Record<typeof costKeys[number], number>;

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid usage snapshot");
}

function object(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function day(value: unknown): string {
  check(typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value));
  const date = new Date(value);
  check(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value);
  return value;
}

function count(value: unknown): number {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return value;
}

function emptyCounts(): Counts {
  return { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 };
}

function addCounts(sum: Counts, value: unknown) {
  check(object(value));
  for (const key of tokenKeys) sum[key] = count(sum[key] + count(value[key]));
  check(count(value.reasoningTokens) <= count(value.outputTokens));
}

function priced(row: Fields): Costs | null {
  const costs = row.categoryCostUsd;
  if (row.costSource !== "modelPriced" || row.unpricedRecords !== 0 || !object(costs)) return null;
  const result = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  for (const key of costKeys) {
    const value = costs[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
    result[key] = value;
  }
  return result;
}

function bucket(value: unknown, since: string, until: string) {
  check(object(value));
  const { provider, model } = value;
  const date = day(value.day);
  check(date >= since && date <= until);
  check(provider === "codex" || provider === "antigravity" || provider === "claude");
  check(typeof model === "string" && model.trim().length > 0);
  return { day: date, provider, model, records: count(value.records), totals: value.totals, costs: priced(value) };
}

type Bucket = ReturnType<typeof bucket>;

function compare(a: Bucket, b: Bucket) {
  for (const key of ["day", "provider", "model"] as const) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  // Canonical addition order keeps floating point subtotals stable across shuffled snapshots.
  for (const key of costKeys) {
    const difference = (a.costs?.[key] ?? 0) - (b.costs?.[key] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

function newGroup({ day, provider, model }: Bucket) {
  return {
    day, provider, model, records: 0, totals: emptyCounts(), unpricedRecords: 0,
    knownCategoryCostUsd: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    totalCostUsd: 0 as number | null,
  };
}

/** Parse a decoded UTC snapshot. Source completeness describes only the supplied snapshot. */
export function parseUsageControl(snapshot: unknown, request: { machine: string; sinceDay: string; untilDay: string }) {
  check(object(snapshot) && snapshot.contractVersion === 6 && snapshot.timeZone === "UTC");
  const { machine, sinceDay, untilDay } = request;
  check(typeof machine === "string" && machine.trim().length > 0);
  check(day(sinceDay) <= day(untilDay) && snapshot.sinceDay === sinceDay && snapshot.untilDay === untilDay);
  const { readAt, buckets, sources } = snapshot;
  check(typeof readAt === "string" && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?Z$/.test(readAt));
  day(readAt.slice(0, 10));
  check(Array.isArray(buckets));
  const rows = buckets.map(value => bucket(value, sinceDay, untilDay)).sort(compare);
  const groups: ReturnType<typeof newGroup>[] = [];
  const totals = emptyCounts();
  for (const row of rows) {
    let group = groups.at(-1);
    if (!group || group.day !== row.day || group.provider !== row.provider || group.model !== row.model) {
      group = newGroup(row);
      groups.push(group);
    }
    group.records = count(group.records + row.records);
    addCounts(group.totals, row.totals);
    if (!row.costs) {
      group.unpricedRecords += row.records;
      group.totalCostUsd = null;
    } else {
      for (const key of costKeys) group.knownCategoryCostUsd[key] += row.costs[key];
    }
  }
  for (const group of groups) {
    addCounts(totals, group.totals);
    const sum = costKeys.reduce((n, key) => n + group.knownCategoryCostUsd[key], 0);
    check(Number.isFinite(sum));
    if (group.totalCostUsd !== null) group.totalCostUsd = sum;
  }
  check(object(snapshot.totals));
  for (const key of tokenKeys) check(snapshot.totals[key] === totals[key]);
  const totalTokens = count(totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens + totals.outputTokens);
  check(snapshot.totalTokens === totalTokens);
  const sourcesComplete = Array.isArray(sources) && sources.length > 0 && sources.every(
    s => object(s) && s.status === "ok" && s.skippedFiles === 0 && s.malformedRecords === 0,
  );
  return { machine, timeZone: "UTC", sinceDay, untilDay, readAt, sourcesComplete, totals, totalTokens, groups };
}
