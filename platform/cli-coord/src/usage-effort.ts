type Provider = "codex" | "claude" | "antigravity";
type Turn = { machineId: string; sessionId: string; turnId: string };
type Origin = Pick<Turn, "machineId"> & Partial<Turn>;
type Response = { responseId: string };
type Issuer = { provider: Provider; model: string };

export type UsageRequest = Issuer & Response & {
  timestampMs: number;
  origins: readonly Origin[];
  weight: number;
};

type Native = { nativeField: string; nativeValue: string };
type Absent = { nativeField: null; nativeValue: null };
export type EffortFact = Issuer & {
  observedAtMs: number;
  role: string | null;
  stage: string | null;
  complexity: number | null;
  eventKind: "initial" | "override" | "fallback" | "retry" | "resume";
} & (
  | ({ source: "request-setting"; scope: Response } & Native)
  | ({ source: "turn-setting"; scope: Turn } & Native)
  | ({ source: "provider-confirmation"; scope: Response | Turn } & Native)
  | ({ source: "provider-unsupported"; scope: Response | Turn } & Absent)
);

type Outcome = ({ outcome: "known" } & Native) | ({ outcome: "unknown" | "unsupported" | "conflict" } & Absent);
type Group = Issuer & Outcome & { requestCount: number; weight: number };

function check(valid: boolean): asserts valid {
  if (!valid) throw new Error("Invalid usage effort input");
}

function shape(row: object, fields: string[]) {
  check(typeof row === "object" && row !== null && !Array.isArray(row));
  const proto = Object.getPrototypeOf(row);
  check(proto === Object.prototype || proto === null);
  for (const key of Reflect.ownKeys(row)) {
    const descriptor = Object.getOwnPropertyDescriptor(row, key);
    check(typeof key === "string" && fields.includes(key) && !!descriptor?.enumerable && "value" in descriptor);
  }
}

function label(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 && !/\p{Cc}/u.test(value);
}

function count(value: number) {
  check(Number.isSafeInteger(value) && value >= 0);
  return value || 0;
}

function issuer({ provider, model }: Issuer) {
  check(["codex", "claude", "antigravity"].includes(provider) && label(model));
  return { provider, model };
}

function origin(row: Origin): Origin {
  shape(row, ["machineId", "sessionId", "turnId"]);
  check(label(row.machineId));
  const result: Origin = { machineId: row.machineId };
  if ("sessionId" in row) {
    check(label(row.sessionId));
    result.sessionId = row.sessionId;
  }
  if ("turnId" in row) {
    check(label(row.turnId));
    result.turnId = row.turnId;
  }
  return result;
}

function complete(row: Origin): row is Turn {
  return row.sessionId !== undefined && row.turnId !== undefined;
}

function scope(row: Response | Turn) {
  check(typeof row === "object" && row !== null);
  if ("responseId" in row) {
    shape(row, ["responseId"]);
    check(label(row.responseId));
    return { responseId: row.responseId };
  }
  const turn = origin(row);
  check(complete(turn));
  return turn;
}

// Rebuild in fixed key order so JSON keys capture exact provenance regardless of input order.
function fact(row: EffortFact): EffortFact {
  shape(row, ["provider", "model", "scope", "observedAtMs", "source", "nativeField", "nativeValue",
    "role", "stage", "complexity", "eventKind"]);
  const { source, nativeField, nativeValue, role, stage, complexity, eventKind } = row;
  check((role === null || label(role)) && (stage === null || label(stage)));
  check(complexity === null || (Number.isInteger(complexity) && complexity >= 1 && complexity <= 10));
  check(["initial", "override", "fallback", "retry", "resume"].includes(eventKind));
  const base = { ...issuer(row), observedAtMs: count(row.observedAtMs), role, stage, complexity, eventKind };
  const target = scope(row.scope);
  if (source === "provider-unsupported") {
    check(nativeField === null && nativeValue === null);
    return { ...base, source, scope: target, nativeField, nativeValue };
  }
  check(label(nativeField) && label(nativeValue));
  const setting = { ...base, nativeField, nativeValue };
  if (source === "request-setting") {
    check("responseId" in target);
    return { ...setting, source, scope: target };
  }
  if (source === "turn-setting") {
    check("machineId" in target);
    return { ...setting, source, scope: target };
  }
  check(source === "provider-confirmation");
  return { ...setting, source, scope: target };
}

function resolve(candidates: EffortFact[]): Outcome {
  const exact = candidates.filter(item => "responseId" in item.scope);
  const winners = exact.length ? exact : candidates;
  const absent = { nativeField: null, nativeValue: null };
  const first = winners[0];
  if (!first) return { outcome: "unknown", ...absent };
  const { nativeField, nativeValue } = first;
  if (winners.some(item => item.nativeField !== nativeField || item.nativeValue !== nativeValue)) {
    return { outcome: "conflict", ...absent };
  }
  if (nativeField === null) return { outcome: "unsupported", ...absent };
  return { outcome: "known", nativeField, nativeValue };
}

function add(groups: Map<string, Group>, actual: Issuer, result: Outcome, weight: number) {
  const key = JSON.stringify([actual, result]);
  const group = groups.get(key) ?? { ...actual, ...result, requestCount: 0, weight: 0 };
  group.requestCount++;
  group.weight += weight;
  groups.set(key, group);
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Two independent partitions of the same requests. Never sum across views. */
export function reconcileUsageEffort(requests: readonly UsageRequest[], facts: readonly EffortFact[]) {
  check(Array.isArray(requests) && Array.isArray(facts));
  const index = new Map<string, Map<string, EffortFact>>();
  for (const raw of facts) {
    const item = fact(raw);
    const key = JSON.stringify([item.provider, item.model, item.scope]);
    const bucket = index.get(key) ?? new Map<string, EffortFact>();
    bucket.set(JSON.stringify(item), item);
    index.set(key, bucket);
  }

  const seen = new Set<string>();
  let total = 0;
  const records = Array.from(requests, row => {
    shape(row, ["provider", "model", "responseId", "timestampMs", "origins", "weight"]);
    const actual = issuer(row);
    const { responseId } = row;
    check(label(responseId) && Array.isArray(row.origins));
    const key = JSON.stringify([actual.provider, responseId]);
    if (seen.has(key)) throw new Error("Duplicate usage request");
    seen.add(key);
    const weight = count(row.weight);
    total += weight;
    if (!Number.isSafeInteger(total)) throw new Error("Unsafe usage weight total");

    const origins = Array.from(row.origins, origin).sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));
    const matches = new Map<string, EffortFact>();
    for (const target of [{ responseId }, ...origins.filter(complete)]) {
      const bucket = index.get(JSON.stringify([actual.provider, actual.model, target]));
      if (bucket) for (const [id, item] of bucket) matches.set(id, item);
    }
    const evidence = [...matches.keys()].sort().map(id => matches.get(id)!);
    const requested = resolve(evidence.filter(item => item.source === "request-setting" || item.source === "turn-setting"));
    const effective = resolve(evidence.filter(item => item.source === "provider-confirmation" || item.source === "provider-unsupported"));
    return { ...actual, responseId, timestampMs: count(row.timestampMs), origins, weight, evidence, requested, effective };
  });
  records.sort((a, b) => compare(a.provider, b.provider) || compare(a.responseId, b.responseId));
  const requested = new Map<string, Group>();
  const effective = new Map<string, Group>();
  for (const record of records) {
    const actual = issuer(record);
    add(requested, actual, record.requested, record.weight);
    add(effective, actual, record.effective, record.weight);
  }
  return { records, requested: [...requested.values()], effective: [...effective.values()] };
}
