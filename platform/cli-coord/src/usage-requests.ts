const categories = [
  "uncachedInputTokens", "cachedInputTokens", "cacheCreationTokens", "outputTokens", "reasoningTokens",
] as const;
type Category = typeof categories[number];
type Key = { provider: "codex" | "antigravity" | "claude"; responseId: string };
type Origin = { machineId: string; sessionId?: string; turnId?: string };
type Facts = { model: string; timestampMs: number } & Record<Category, number | null>;
type Request = Key & Facts & { origins: Origin[] };
type Group = Pick<Key, "provider"> & { model: string } & Record<Category, { known: number; unknownRequests: number }>;

const fields = new Set<string>([
  "provider", "responseId", "model", "timestampMs", "machineId", "sessionId", "turnId", ...categories,
]);

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value && !/\p{Cc}/u.test(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function consistent({ outputTokens, reasoningTokens }: Facts): boolean {
  return reasoningTokens === null || outputTokens === null || reasoningTokens <= outputTokens;
}

// Recover the key independently so a malformed mirror can still quarantine it.
// Read only own data descriptors, including when rejecting non-JSON objects.
function readKey(row: object): Key | null {
  const provider = Object.getOwnPropertyDescriptor(row, "provider")?.value;
  const responseId = Object.getOwnPropertyDescriptor(row, "responseId")?.value;
  if (provider !== "codex" && provider !== "antigravity" && provider !== "claude") return null;
  return identifier(responseId) ? { provider, responseId } : null;
}

function parse(row: object): { facts: Facts; origin: Origin } | null {
  const proto = Object.getPrototypeOf(row);
  if (proto !== Object.prototype && proto !== null) return null;
  const data: Record<string, unknown> = Object.create(null);
  for (const name of Reflect.ownKeys(row)) {
    if (typeof name !== "string" || !fields.has(name)) return null;
    const descriptor = Object.getOwnPropertyDescriptor(row, name);
    if (!descriptor?.enumerable || !("value" in descriptor)) return null;
    data[name] = descriptor.value;
  }
  const { model, timestampMs, machineId, sessionId, turnId } = data;
  if (!identifier(model) || !count(timestampMs) || !identifier(machineId)) return null;
  const origin: Origin = Object.create(null);
  origin.machineId = machineId;
  if ("sessionId" in data) {
    if (!identifier(sessionId)) return null;
    origin.sessionId = sessionId;
  }
  if ("turnId" in data) {
    if (!identifier(turnId)) return null;
    origin.turnId = turnId;
  }
  const facts: Facts = Object.assign(Object.create(null), { model, timestampMs: timestampMs || 0 });
  for (const category of categories) {
    const value = data[category];
    if (value !== null && !count(value)) return null;
    facts[category] = value === null ? null : value || 0; // Canonicalize negative zero.
  }
  return consistent(facts) ? { facts, origin } : null;
}

function merge(current: Facts, next: Facts): boolean {
  if (current.model !== next.model || current.timestampMs !== next.timestampMs) return false;
  for (const category of categories) {
    const value = next[category];
    if (value === null) continue;
    if (current[category] !== null && current[category] !== value) return false;
    current[category] = value;
  }
  return consistent(current);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byKey(a: Key, b: Key): number {
  return compare(a.provider, b.provider) || compare(a.responseId, b.responseId);
}

function summarize(requests: Request[]): Group[] {
  const groups = new Map<string, Group>();
  for (const request of requests) {
    const { provider, model } = request;
    const id = JSON.stringify([provider, model]);
    let group = groups.get(id);
    if (!group) {
      group = Object.assign(Object.create(null), { provider, model }) as Group;
      for (const category of categories) group[category] = { known: 0, unknownRequests: 0 };
      groups.set(id, group);
    }
    for (const category of categories) {
      const value = request[category];
      const subtotal = group[category];
      if (value === null) subtotal.unknownRequests++;
      else {
        subtotal.known += value;
        if (!Number.isSafeInteger(subtotal.known)) throw new RangeError("Unsafe token subtotal");
      }
    }
  }
  return [...groups.values()].sort((a, b) => compare(a.provider, b.provider) || compare(a.model, b.model));
}

/**
 * Partial coverage of supplied normalized JSON metadata only. Callers supply the
 * issuing provider and canonical response ID; we never infer a provider from a model.
 * Input categories are disjoint. Reasoning is a breakdown within output.
 * No durable collection or cost calculation. Unknown counts are explicit nulls.
 */
export function reduceUsageRequests(observations: readonly unknown[]) {
  const accepted = new Map<string, { request: Request; origins: Map<string, Origin> }>();
  const conflicts = new Map<string, Key>();
  let invalidObservationCount = 0;

  for (const row of observations) {
    if (typeof row !== "object" || row === null) {
      invalidObservationCount++;
      continue;
    }
    const key = readKey(row);
    if (!key) {
      invalidObservationCount++;
      continue;
    }
    const id = JSON.stringify([key.provider, key.responseId]);
    const sighting = parse(row);
    const previous = accepted.get(id);
    if (!sighting) invalidObservationCount++;
    if (conflicts.has(id)) continue;
    if (!sighting || (previous && !merge(previous.request, sighting.facts))) {
      accepted.delete(id);
      conflicts.set(id, key);
      continue;
    }
    const entry = previous ?? { request: { ...key, ...sighting.facts, origins: [] }, origins: new Map<string, Origin>() };
    const { origin } = sighting;
    entry.origins.set(JSON.stringify([origin.machineId, origin.sessionId, origin.turnId]), origin);
    accepted.set(id, entry);
  }

  const requests = [...accepted.values()].map(({ request, origins }) => {
    request.origins = [...origins.values()].sort((a, b) =>
      compare(a.machineId, b.machineId) || compare(a.sessionId ?? "", b.sessionId ?? "") ||
      compare(a.turnId ?? "", b.turnId ?? ""));
    return request;
  }).sort(byKey);
  return { requests, conflicts: [...conflicts.values()].sort(byKey), invalidObservationCount, groups: summarize(requests) };
}
