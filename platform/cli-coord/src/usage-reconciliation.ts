import type { parseUsageControl } from "./usage-control";
import type { UsageBatch, UsageObservation } from "./usage-ledger";
import { reduceUsageRequests } from "./usage-requests";

type Control = ReturnType<typeof parseUsageControl>;
type Bucket = Pick<Control["groups"][number], "provider" | "model">;
const categories = [
  "uncachedInputTokens", "cachedInputTokens", "cacheCreationTokens", "outputTokens", "reasoningTokens",
] as const;
type Category = typeof categories[number];
type Counts = Record<Category, number | null>;
type Totals = Record<Category, { known: number; unknown: number }>;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid usage comparison");
}

function safeCount(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}

function byCategory<T>(value: (key: Category) => T) {
  return Object.fromEntries(categories.map(key => [key, value(key)])) as Record<Category, T>;
}

function empty() {
  return { count: 0, totals: byCategory(() => ({ known: 0, unknown: 0 })) };
}

function add(summary: ReturnType<typeof empty>, row: Counts) {
  summary.count++;
  for (const key of categories) {
    const value = row[key];
    if (value === null) summary.totals[key].unknown++;
    else {
      summary.totals[key].known += value;
      check(Number.isSafeInteger(summary.totals[key].known));
    }
  }
}

function bucketId({ provider, model }: Bucket) {
  return JSON.stringify([provider, model]);
}

function compare(a: Bucket, b: Bucket) {
  if (a.provider !== b.provider) return a.provider < b.provider ? -1 : 1;
  return a.model === b.model ? 0 : a.model < b.model ? -1 : 1;
}

type Sample = Bucket & Counts & { timestampMs: number };

function summarize(rows: readonly Sample[], selected: (row: Sample) => boolean) {
  const groups = new Map<string, Bucket & ReturnType<typeof empty>>();
  for (const row of rows) {
    if (!selected(row)) continue;
    const id = bucketId(row);
    const group = groups.get(id) ?? { provider: row.provider, model: row.model, ...empty() };
    add(group, row);
    groups.set(id, group);
  }
  return groups;
}

function reduce(rows: UsageObservation[], selected: (row: Sample) => boolean) {
  // Conflict detection and checked subtotals must see even the out-of-day mirrors.
  const { requests, conflicts, invalidObservationCount } = reduceUsageRequests(rows);
  return {
    diagnostics: { conflictingKeys: conflicts.length, invalidObservationCount },
    groups: summarize(requests, selected),
  };
}

function gaps(control: Totals | null, keyed: Totals, residual: Totals) {
  return byCategory(key => {
    const difference = control && !keyed[key].unknown ? control[key].known - keyed[key].known : null;
    const remaining = difference === null || residual[key].unknown ? null : difference - residual[key].known;
    check(remaining === null || Number.isSafeInteger(remaining));
    return { controlMinusKeyed: difference, controlMinusKeyedMinusResidual: remaining };
  });
}

function machineRows(day: string, control: Control | undefined, keyed: ReturnType<typeof summarize>,
  residual: ReturnType<typeof summarize>) {
  const controls = new Map<string, Control["groups"][number]>();
  for (const group of control?.groups ?? []) {
    check(safeCount(group.records) && categories.every(key => safeCount(group.totals[key])));
    if (group.day === day) controls.set(bucketId(group), group);
  }
  const all = new Map<string, Bucket>([...keyed, ...residual, ...controls]);
  return [...all.values()].sort(compare).map(({ provider, model }) => {
    const id = bucketId({ provider, model });
    const group = controls.get(id);
    const snapshot = group ? {
      count: group.records, totals: byCategory(key => ({ known: group.totals[key], unknown: 0 })),
    } : null;
    const requests = keyed.get(id) ?? empty();
    const unmatched = residual.get(id) ?? empty();
    return {
      provider, model, control: snapshot,
      keyed: { count: requests.count, totals: requests.totals },
      residual: { count: unmatched.count, totals: unmatched.totals },
      gaps: gaps(snapshot?.totals ?? null, requests.totals, unmatched.totals),
    };
  });
}

/** Supplied ledger pages only. Source completeness describes the control alone. */
export function reconcileUsageDay(input: {
  day: string;
  expectedMachines: readonly string[];
  batches: readonly UsageBatch[];
  controls: readonly Control[];
}) {
  const { day, expectedMachines, batches, controls } = input;
  const start = Date.parse(day);
  check(/^20\d\d-\d\d-\d\d$/.test(day) && Number.isFinite(start) && new Date(start).toISOString().slice(0, 10) === day);
  const selected = ({ timestampMs }: Sample) => start <= timestampMs && timestampMs < start + 86_400_000;
  const hosts = new Map<string, { keyed: UsageObservation[]; residual: UsageObservation[]; control?: Control }>();
  check(expectedMachines.length);
  for (const machine of expectedMachines) {
    check(typeof machine === "string" && machine.trim() && !hosts.has(machine));
    hosts.set(machine, { keyed: [], residual: [] });
  }
  for (const control of controls) {
    const host = hosts.get(control.machine);
    check(host && !host.control && control.timeZone === "UTC" && control.sinceDay <= day && day <= control.untilDay);
    host.control = control;
  }
  const seen = new Set<string>();
  const union: UsageObservation[] = [];
  for (const { machineId, producerId, sequence, observations } of batches) {
    const id = JSON.stringify([machineId, producerId, sequence]);
    const host = hosts.get(machineId);
    check(host && safeCount(sequence) && sequence > 0 && !seen.has(id));
    seen.add(id);
    for (const row of observations) {
      check(row.machineId === machineId);
      for (const key of categories) {
        const value = row[key];
        check(value === null || safeCount(value));
      }
      if (row.responseId === null) host.residual.push(row);
      else {
        host.keyed.push(row);
        union.push(row);
      }
    }
  }

  const machines = [...hosts.keys()].sort().map(machineId => {
    const { keyed, residual, control } = hosts.get(machineId)!;
    const { diagnostics, groups } = reduce(keyed, selected);
    summarize(residual, () => true); // Check input-wide residual subtotals before day selection too.
    const rows = machineRows(day, control, groups, summarize(residual, selected));
    return {
      machineId, missingControl: !control, sourcesComplete: control?.sourcesComplete ?? null,
      readAt: control?.readAt ?? null, empty: rows.length === 0, diagnostics, rows,
    };
  });
  const { diagnostics, groups } = reduce(union, selected);
  return { day, scope: "partial" as const, machines, union: { diagnostics, rows: [...groups.values()].sort(compare) } };
}
