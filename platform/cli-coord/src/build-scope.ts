import { UsageError } from "../../../apps/cli/src/errors.ts";

const fields = ["reads", "writes", "deletes", "moves", "consumes", "changes", "resources", "generators", "compatibility"] as const;

function invalid(field: string): never {
  throw new UsageError(`Invalid scope.${field}. Expected a version 1 declaration with literal repository-relative paths and nonempty IDs. Nothing was recorded`);
}

function object(value: unknown, keys: readonly string[], field: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(field);
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(key);
  return value as Record<string, unknown>;
}

function list<T>(value: unknown, field: string, parse: (entry: unknown, field: string) => T): T[] {
  if (!Array.isArray(value)) invalid(field);
  return value.map((entry, i) => parse(entry, `${field}[${i}]`));
}

function id(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) invalid(field);
  return value;
}

function path(value: unknown, field: string) {
  const raw = id(value, field).replaceAll("\\", "/");
  const parts = raw.split("/").filter((p) => p && p !== ".");
  const normalized = parts.join("/");
  if (raw !== raw.trim() || !normalized.trim() || raw.startsWith("/") || /^[a-z]:/i.test(normalized) || parts.includes("..") ||
      /[*?[\]{}]|[!+@]\(/.test(raw)) invalid(field);
  return normalized;
}

function move(value: unknown, field: string) {
  const m = object(value, ["from", "to"], field);
  return { from: path(m.from, field), to: path(m.to, field) };
}

function generator(value: unknown, field: string) {
  const g = object(value, ["id", "outputs"], field);
  return { id: id(g.id, field), outputs: list(g.outputs, field, path) };
}

export function parseScope(value: unknown) {
  const s = object(value, ["version", ...fields], "declaration");
  if (s.version !== 1) invalid("version");
  const compatibility = s.compatibility;
  if (compatibility !== undefined && compatibility !== "additive" && compatibility !== "breaking" && compatibility !== "unknown") invalid("compatibility");
  const optional = <T>(key: typeof fields[number], parse: (entry: unknown, field: string) => T) =>
    s[key] === undefined ? undefined : list(s[key], key, parse);
  return {
    version: 1 as const,
    reads: optional("reads", path), writes: optional("writes", path), deletes: optional("deletes", path),
    moves: optional("moves", move), consumes: optional("consumes", id), changes: optional("changes", id),
    resources: optional("resources", id), generators: optional("generators", generator), compatibility,
  };
}

type Scope = ReturnType<typeof parseScope>;

export interface BuildScope {
  reason: string | null;
  planner?: Scope | undefined;
  checker?: Scope | undefined;
  writes?: string[];
}

export function projectScope(planner: unknown, checker: unknown): BuildScope {
  const sides = [planner, checker].map((raw) => raw === undefined ? undefined : parseScope(raw));
  const writes = new Set<string>();
  const reasons: string[] = [];
  for (const [i, side] of sides.entries()) {
    const name = i === 0 ? "planner" : "checker";
    if (!side) {
      reasons.push(`missing ${name} scope`);
      continue;
    }
    const missing = fields.filter((key) => side[key] === undefined);
    if (missing.length) reasons.push(`incomplete ${name} scope (missing ${missing.join(", ")})`);
    if (side.compatibility === "unknown") reasons.push(`unknown ${name} compatibility`);
    for (const p of [...side.writes ?? [], ...side.deletes ?? []]) writes.add(p);
    for (const m of side.moves ?? []) writes.add(m.from).add(m.to);
    for (const g of side.generators ?? []) for (const p of g.outputs) writes.add(p);
  }
  if (sides[0]?.compatibility && sides[1]?.compatibility && sides[0].compatibility !== sides[1].compatibility) reasons.push("conflicting compatibility");
  return { reason: reasons.join("; ") || null, planner: sides[0], checker: sides[1], writes: [...writes].sort() };
}

export const T3_MESSAGE_LIMIT = 120_000;

export function withBuildScope(brief: string, scope: BuildScope): string {
  const { reason, ...details } = scope;
  const status = reason ? `conservative (${reason})` : "declared";
  const heading = brief + `\n\n## Build scope — ${status}`;
  const { planner, checker, writes } = details;
  if (!planner && !checker) return heading;
  const full = heading + "\n" + JSON.stringify(details);
  if (reason || full.length <= T3_MESSAGE_LIMIT || !writes) return full;

  // Only the launch representation may reference the literal union. Order is evidence too.
  const compact = (side: Scope | undefined) =>
    side?.writes?.length === writes.length && side.writes.every((path, i) => path === writes[i])
      ? { ...side, writes: { ref: "writes" } }
      : side;
  return heading + "\n" + JSON.stringify({ ...details, planner: compact(planner), checker: compact(checker) });
}

/** Older HTTP and SSH servers return only the queued work order. */
export function ensureClaimScope(response: { claimed: { brief: string } | null; error: string | null; scope_included?: boolean }) {
  if (response.claimed && !response.error && !response.scope_included) {
    response.claimed.brief = withBuildScope(response.claimed.brief, { reason: "scope unavailable" });
    response.scope_included = true;
  }
}
