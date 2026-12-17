import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

export interface ConsumerEdge {
  producer: string;
  consumer: string;
  kind: "generated" | "contract";
}

type Step = { project: string; via: ConsumerEdge["kind"] | "dependsOn" | "changed" };
type Impact =
  | { full: true; reason: string }
  | {
      full: false;
      affected: { project: string; path: Step[] }[];
      excluded: { project: string; reason: string }[];
    };

function mapping(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function config(file: string) {
  const data: unknown = Bun.YAML.parse(readFileSync(file, "utf8"));
  if (!mapping(data)) throw new Error(`Invalid mapping in ${file}`);
  return data;
}

function graph(root: string, edges: readonly ConsumerEdge[]) {
  const { projects } = config(join(root, ".moon/workspace.yml"));
  if (!mapping(projects) || !Object.keys(projects).length) throw new Error("Invalid moon projects");
  const consumers = new Map<string, Step[]>();
  const sources = new Set<string>();
  for (const project of Object.keys(projects).sort()) {
    consumers.set(project, []);
  }

  function add(producer: string, consumer: string, via: Step["via"]) {
    const list = consumers.get(producer);
    if (!list || !consumers.has(consumer)) {
      throw new Error(`Unknown ${via} reference: ${producer} -> ${consumer}`);
    }
    list.push({ project: consumer, via });
  }

  for (const project of consumers.keys()) {
    const source = projects[project];
    if (!project.trim() || typeof source !== "string" || !source.trim() || /[*?{}[\]!]/.test(source)) {
      throw new Error(`Unsupported moon project: ${project}`);
    }
    const path = posix.normalize(source.replaceAll("\\", "/")).replace(/\/$/, "");
    if (!path || path.startsWith("/") || /^([a-z]:|\.\.(\/|$))/i.test(path) || sources.has(path)) {
      throw new Error(`Invalid or ambiguous project root: ${source}`);
    }
    sources.add(path);
    const { dependsOn = [] } = config(join(root, path, "moon.yml"));
    if (!Array.isArray(dependsOn)) throw new Error(`Invalid dependsOn for ${project}`);
    for (const id of dependsOn) {
      if (typeof id !== "string" || /^[#^~:$@!]/.test(id) || /[*?{}[\]]/.test(id)) {
        throw new Error(`Unsupported dependsOn for ${project}`);
      }
      add(id, project, "dependsOn");
    }
  }
  if (!Array.isArray(edges)) throw new Error("Invalid consumer edges");
  for (const { producer, consumer, kind } of edges) {
    if (kind !== "generated" && kind !== "contract") throw new Error("Unsupported consumer edge");
    add(producer, consumer, kind);
  }
  return consumers;
}

function owner(scope: string) {
  if (scope === "repo:shared") throw new Error("Shared repository change");
  const match = /^project:([^/]+)(?:\/feature:([^/]+))?$/.exec(scope);
  const [, id, feature] = match ?? [];
  for (const part of [id, feature]) {
    if (part === undefined) continue;
    const decoded = decodeURIComponent(part);
    if (!decoded.trim() || encodeURIComponent(decoded) !== part) throw new Error(`Invalid scope: ${scope}`);
  }
  if (!id) throw new Error(`Invalid scope: ${scope}`);
  return decodeURIComponent(id);
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Rebuild for every query. Explanations are advisory and never change verification gates. */
export function explainAffectedProjects(
  root: string,
  scopes: readonly string[],
  edges: readonly ConsumerEdge[] = [],
): Impact {
  try {
    if (!Array.isArray(scopes) || !scopes.length) throw new Error("Missing change scopes");
    const queue = [...new Set(scopes.map(owner))].sort();
    const consumers = graph(root, edges);
    const paths = new Map<string, Step[]>();
    for (const project of queue) {
      if (!consumers.has(project)) throw new Error(`Unknown changed project: ${project}`);
      paths.set(project, [{ project, via: "changed" }]);
    }

    // Sorted roots and neighbours make first discovery the least shortest path, even in cycles.
    for (const project of queue) {
      const next = consumers.get(project)!;
      next.sort((a, b) => compare(a.project, b.project) || compare(a.via, b.via));
      for (const step of next) {
        if (paths.has(step.project)) continue;
        paths.set(step.project, [...paths.get(project)!, step]);
        queue.push(step.project);
      }
    }

    const result: Impact = { full: false, affected: [], excluded: [] };
    for (const project of consumers.keys()) {
      const path = paths.get(project);
      if (path) result.affected.push({ project, path });
      else result.excluded.push({ project, reason: "No dependency path from any changed project" });
    }
    return result;
  } catch (error) {
    return { full: true, reason: String(error) };
  }
}
