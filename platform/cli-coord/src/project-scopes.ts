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
  const outputs = new Map<string, string>();
  for (const [key, source] of Object.entries(projects)) {
    if (!key.trim() || typeof source !== "string" || /[*?{}[\]!]/.test(source)) return;
    const path = relativePath(source);
    if (!path) return;
    add(boundaries, path, projectId(key));
  }

  const features = (overrides.features ?? []).map(({ path, project, name }) => ({
    path: relativePath(path), project, name,
  }));
  // Validate against project roots before adding any feature boundaries.
  for (const { path, project, name } of features) {
    if (!path || !name.trim() || closest(boundaries, path) !== projectId(project)) return;
  }
  for (const { path, project, name } of features) {
    if (path) add(boundaries, path, featureId(project, name));
  }
  for (const output of overrides.generated ?? []) {
    const path = relativePath(output.path);
    const { project, feature } = output;
    if (!path || !Object.hasOwn(projects, project) || (feature !== undefined && !feature.trim())) return;
    add(outputs, path, feature ? featureId(project, feature) : projectId(project));
  }
  return { boundaries, outputs };
}

/** Read once. Unsupported or incomplete metadata must never narrow ownership. */
export function discoverProjectScopes(root: string, overrides: ScopeOverrides = {}) {
  let index: ReturnType<typeof readBoundaries>;
  try {
    index = readBoundaries(root, overrides);
  } catch {
    // Missing, unreadable or malformed workspace.
    index = undefined;
  }

  function scopeFor(input: string): string {
    const path = relativePath(input);
    if (!index || !path) return shared;
    return closest(index.outputs, path) ?? closest(index.boundaries, path) ?? shared;
  }

  return {
    scopeFor,
    renameScopes: (from: string, to: string) => [scopeFor(from), scopeFor(to)] as const,
  };
}
