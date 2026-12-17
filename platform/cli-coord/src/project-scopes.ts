import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

const shared = "repo:shared";

export interface ScopeOverrides {
  /** Repository-relative boundaries within the named project. */
  features?: readonly { path: string; project: string; name: string }[];
  /** Output files or directories may live outside their producer's project. */
  generated?: readonly { path: string; project: string; feature?: string }[];
}

// Lexical only: deleted files and both sides of a rename must still resolve.
function relativePath(input: string): string | undefined {
  const path = input.replaceAll("\\", "/");
  if (!path || path.includes("\0") || path.startsWith("/")) return;
  const clean = posix.normalize(path).replace(/\/$/, "");
  if (clean === ".." || clean.startsWith("../") || /^[a-z]:/i.test(clean)) return;
  return clean;
}

export function projectRoot(source: unknown) {
  if (typeof source !== "string" || /[*?{}[\]!]/.test(source)) return;
  return relativePath(source);
}

function add(index: Map<string, string>, path: string, scope: string) {
  const prior = index.get(path);
  index.set(path, prior && prior !== scope ? shared : scope);
}

function closest(index: Map<string, string>, path: string): string | undefined {
  for (;;) {
    const scope = index.get(path);
    if (scope || path === ".") return scope;
    path = posix.dirname(path);
  }
}

function projectId(key: string) {
  return `project:${encodeURIComponent(key)}`;
}

function featureId(key: string, name: string) {
  return `${projectId(key)}/feature:${encodeURIComponent(name)}`;
}

function readBoundaries(root: string, overrides: ScopeOverrides) {
  const yaml = readFileSync(join(root, ".moon/workspace.yml"), "utf8");
  const { projects } = Bun.YAML.parse(yaml) as { projects: unknown };
  if (!projects || typeof projects !== "object" || Array.isArray(projects)) return;

  const boundaries = new Map<string, string>();
  for (const [key, source] of Object.entries(projects)) {
    const path = projectRoot(source);
    if (!key.trim() || !path) return;
    add(boundaries, path, projectId(key));
  }

  const projectRoots = new Map(boundaries);
  for (const feature of overrides.features ?? []) {
    const path = relativePath(feature.path);
    if (!path || !feature.name.trim() || projectRoots.has(path)) return;
    if (closest(projectRoots, path) !== projectId(feature.project)) return;
    add(boundaries, path, featureId(feature.project, feature.name));
  }

  const producers = new Set(boundaries.values());
  for (const output of overrides.generated ?? []) {
    const path = relativePath(output.path);
    const { project, feature } = output;
    const producer = feature === undefined ? projectId(project) : featureId(project, feature);
    if (!path || !producers.has(producer)) return;
    add(boundaries, path, producer);
  }
  return boundaries;
}

/** Read once. Unsupported or incomplete metadata must never narrow ownership. */
export function discoverProjectScopes(root: string, overrides: ScopeOverrides = {}) {
  let index: ReturnType<typeof readBoundaries>;
  try {
    index = readBoundaries(root, overrides);
  } catch {
    // Unreadable or malformed YAML leaves every path shared.
  }

  function scopeFor(input: string): string {
    const path = relativePath(input);
    if (!index || !path) return shared;
    return closest(index, path) ?? shared;
  }

  return {
    scopeFor,
    renameScopes: (from: string, to: string) => [scopeFor(from), scopeFor(to)] as const,
  };
}
