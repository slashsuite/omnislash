import { types } from "node:util";
import type { reduceUsageRequests } from "./usage-requests";

type Request = ReturnType<typeof reduceUsageRequests>["requests"][number];
type Scope = { responseId: string } | { machineId: string; sessionId: string; turnId: string };

function check(valid: unknown): asserts valid {
  if (!valid) throw new TypeError("Invalid usage attribution input");
}

function identifier(value: unknown): string {
  check(typeof value === "string" && value.length && value.trim() === value && !/\p{Cc}/u.test(value));
  return value;
}

// Snapshot only own data fields. Never invoke accessors or serialize the caller's objects.
function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  check(typeof value === "object" && value !== null && !types.isProxy(value) && !Array.isArray(value));
  const proto = Object.getPrototypeOf(value);
  check(proto === null || proto === Object.prototype);
  // A clone would traverse hidden collection entries, including their getters.
  check(!types.isMap(value) && !types.isSet(value));
  const data: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    check(typeof key === "string" && allowed.includes(key));
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    check(descriptor?.enumerable && "value" in descriptor);
    data[key] = descriptor.value;
  }
  return data;
}

function parseScope(value: unknown): Scope {
  const scope = fields(value, ["responseId", "machineId", "sessionId", "turnId"]);
  if ("responseId" in scope) {
    check(Object.keys(scope).length === 1);
    return { responseId: identifier(scope.responseId) };
  }
  return {
    machineId: identifier(scope.machineId), sessionId: identifier(scope.sessionId), turnId: identifier(scope.turnId),
  };
}

function parsePr(value: unknown) {
  const { repo, number, head } = fields(value, ["repo", "number", "head"]);
  check(typeof number === "number" && Number.isSafeInteger(number) && number > 0);
  check(typeof head === "string" && /^[0-9a-f]{40}$/.test(head));
  return { repo: identifier(repo), number, head };
}

// A stripped prototype can hide a built-in brand. Structured cloning preserves
// those brands or fails. Only clone after checking every reachable data field.
function checkRecordBrands(value: unknown) {
  try {
    const copy = structuredClone(value) as Record<string, unknown>;
    for (const record of [copy, copy.scope, copy.pr]) {
      if (record !== undefined) check(Object.getPrototypeOf(record) === Object.prototype);
    }
  } catch {
    throw new TypeError("Invalid usage attribution input");
  }
}

function parseFact(value: unknown) {
  const row = fields(value, [
    "eventId", "provider", "scope", "confidence", "source", "project", "ticket", "role", "stage", "runId", "pr",
  ]);
  const { provider, confidence } = row;
  check(provider === "codex" || provider === "claude" || provider === "antigravity");
  check(confidence === "verified" || confidence === "inferred");
  const fact = {
    eventId: identifier(row.eventId), provider, scope: parseScope(row.scope), confidence,
    source: identifier(row.source), project: identifier(row.project), ticket: identifier(row.ticket),
    role: identifier(row.role), stage: identifier(row.stage),
    ...("runId" in row && { runId: identifier(row.runId) }),
    ...("pr" in row && { pr: parsePr(row.pr) }),
  } as const;
  checkRecordBrands(value);
  return fact;
}

type Fact = ReturnType<typeof parseFact>;

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueFacts(input: readonly unknown[]) {
  check(!types.isProxy(input) && Array.isArray(input) && Object.getPrototypeOf(input) === Array.prototype);
  check(Reflect.ownKeys(input).length === input.length + 1);
  const events = new Map<string, Fact>();
  for (let i = 0; i < input.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(input, i);
    check(descriptor?.enumerable && "value" in descriptor);
    const fact = parseFact(descriptor.value);
    const prior = events.get(fact.eventId);
    // Parsing rebuilds each level in fixed field order, including optional facets.
    check(!prior || JSON.stringify(prior) === JSON.stringify(fact));
    events.set(fact.eventId, fact);
  }
  return [...events.values()].sort((a, b) => compare(a.eventId, b.eventId));
}

/** Supply only accepted keyed requests from reconciliation. Evidence never changes token counts. */
export function attributeUsageRequests(requests: readonly Request[], evidence: readonly unknown[]) {
  check(Array.isArray(requests));
  const index = new Map<string, Set<Fact[]>>();
  function bind(key: string, matches: Fact[]) {
    const targets = index.get(key) ?? new Set<Fact[]>();
    targets.add(matches);
    index.set(key, targets);
  }

  const rows = requests.map((request: Request) => {
    const { provider, responseId, origins } = request;
    const key = JSON.stringify([provider, responseId]);
    check(!index.has(key));
    const matches: Fact[] = [];
    bind(key, matches);
    for (const { machineId, sessionId, turnId } of origins) {
      if (sessionId && turnId) bind(JSON.stringify([provider, machineId, sessionId, turnId]), matches);
    }
    return { request, evidence: matches };
  });

  const unmatchedEventIds: string[] = [];
  for (const fact of uniqueFacts(evidence)) {
    const { provider, scope } = fact;
    const key = "responseId" in scope ? [provider, scope.responseId]
      : [provider, scope.machineId, scope.sessionId, scope.turnId];
    const targets = index.get(JSON.stringify(key));
    if (!targets) unmatchedEventIds.push(fact.eventId);
    else for (const matches of targets) matches.push(fact);
  }

  rows.sort(({ request: a }, { request: b }) => compare(a.provider, b.provider) || compare(a.responseId, b.responseId));
  const allocations = rows.map(row => {
    const pairs = new Set(row.evidence.filter(fact => fact.confidence === "verified")
      .map(fact => JSON.stringify([fact.project, fact.ticket])));
    const kind = pairs.size === 0 ? "unknown" : pairs.size === 1 ? "exclusive" : "shared";
    return { ...row, kind } as const;
  });
  return { allocations, unmatchedEventIds };
}
