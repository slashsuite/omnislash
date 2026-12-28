import { UsageError } from "../../../apps/cli/src/errors.ts";
import { projectScope, type BuildScope } from "./build-scope.ts";

const workspace = new Set([
  "package.json", "pnpm-workspace.yaml", "bun.lock", "bun.lockb", "yarn.lock",
  "pnpm-lock.yaml", "package-lock.json", "npm-shrinkwrap.json", "moon.yml",
]);
const exclusive = (path: string) => workspace.has(path) || path === ".moon" || path.startsWith(".moon/");
const migration = (path: string) => /(^|\/)migrations?(\/|$)/.test(path);

export interface ScopeGraph {
  owner(path: string): string;
  impact(projects: string[]): { full: true; reason: string } | { full: false; affected: { project: string }[] };
}

function normalize(input: BuildScope, graph: ScopeGraph) {
  // Recompute the union even for wire data. Never trust a cached writes list alone.
  let scope: BuildScope;
  try {
    scope = projectScope(input.planner, input.checker);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    scope = { reason: "invalid scope" };
  }
  const sides = [scope.planner, scope.checker];
  const writes = scope.writes ?? [];
  const reads = sides.flatMap(s => s?.reads ?? []);
  const breaking = sides.some(s => s?.compatibility === "breaking");
  const unknown = new Set<string>();
  if (input.reason || scope.reason) unknown.add(input.reason || scope.reason!);
  const projects = new Set<string>();
  const producers = new Set<string>();
  const migrations = new Map<string, string>();
  for (const path of [...writes, ...reads]) {
    if (exclusive(path)) continue;
    const owner = graph.owner(path);
    if (owner === "repo:shared") {
      unknown.add(`unknown owner of ${path}`);
      continue;
    }
    projects.add(owner);
    if (writes.includes(path)) {
      producers.add(owner);
      if (migration(path)) migrations.set(path, owner);
    }
  }
  const affected = new Set<string>();
  if (projects.size || breaking) {
    const impact = graph.impact([...(breaking ? producers : projects)].sort());
    if (impact.full) unknown.add(impact.reason);
    else if (breaking) for (const { project } of impact.affected) affected.add(`project:${encodeURIComponent(project)}`);
  }
  return {
    reads, writes, projects, migrations, affected, unknown, breaking,
    resources: sides.flatMap(s => s?.resources ?? []),
    changes: sides.flatMap(s => s?.changes ?? []),
    consumes: sides.flatMap(s => s?.consumes ?? []),
  };
}

type Scope = ReturnType<typeof normalize>;

function collision(a: string, b: string) {
  if (a === b) return a;
  if (a.startsWith(b + "/") || b.startsWith(a + "/")) return [a, b].sort().join(" and ");
}

function conflicts(a: Scope, b: Scope, block: (reason: string) => void) {
  for (const path of a.writes) {
    if (exclusive(path)) block(`workspace write ${path}`);
    for (const write of b.writes) {
      const paths = collision(path, write);
      if (paths) block(`shared write ${paths}`);
    }
    for (const read of b.reads) {
      const paths = collision(path, read);
      if (paths) block(`read/write ${paths}`);
    }
  }
  for (const id of a.resources) if (b.resources.includes(id)) block(`exclusive resource ${id}`);
  for (const [path, owner] of a.migrations) if (b.projects.has(owner)) block(`migration ${path} in ${owner}`);
  if (!a.breaking) return;
  for (const id of a.changes) if (b.consumes.includes(id)) block(`breaking change ${id}`);
  for (const project of b.projects) {
    if (a.affected.has(project)) block(`breaking change in ${a.writes.join(", ")} affects ${project}`);
  }
}

/** Compare literal paths and opaque IDs against a supplied ownership and impact lookup. */
export function scopeCompatibility(incoming: BuildScope, live: readonly { id: number; scope: BuildScope }[], graph: ScopeGraph) {
  const mine = normalize(incoming, graph);
  const reasons = new Set([...mine.unknown].map(reason => `incoming: ${reason}`));
  const blockers = new Set<number>();
  for (const { id, scope } of live) {
    const other = normalize(scope, graph);
    for (const reason of other.unknown) reasons.add(`row #${id}: ${reason}`);
    const block = (reason: string) => {
      blockers.add(id);
      reasons.add(`row #${id}: ${reason}`);
    };
    conflicts(mine, other, block);
    conflicts(other, mine, block);
  }
  const verdict = blockers.size ? "wait" : reasons.size ? "needs_refinement" : "start";
  return { verdict, reasons: [...reasons].sort(), blockingRowIds: [...blockers].sort((a, b) => a - b) };
}
