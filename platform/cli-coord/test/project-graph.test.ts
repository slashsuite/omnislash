import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ConsumerEdge, explainAffectedProjects } from "../src/project-graph.ts";
import { discoverProjectScopes } from "../src/project-scopes.ts";

const roots: string[] = [];
function fixture(projects: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "project-graph-"));
  roots.push(root);
  mkdirSync(join(root, ".moon"));
  const sources: Record<string, string> = {};
  for (const [id, yaml] of Object.entries(projects)) {
    sources[id] = id;
    mkdirSync(join(root, id), { recursive: true });
    writeFileSync(join(root, id, "moon.yml"), yaml);
  }
  writeFileSync(join(root, ".moon/workspace.yml"), JSON.stringify({ projects: sources }));
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("feature changes reach declared, generated and contract consumers and explain exclusions", () => {
  const root = fixture({ web: "dependsOn: ['@org/lib']", other: "{}", mobile: "{}", "@org/lib": "{}", api: "{}" });
  const scope = discoverProjectScopes(root, {
    features: [{ path: "@org/lib/src", project: "@org/lib", name: "client/v2" }],
  }).scopeFor("@org/lib/src/index.ts");
  const lib = { project: "@org/lib", via: "changed" } as const;
  const api = { project: "api", via: "generated" } as const;
  expect(explainAffectedProjects(root, [scope], [
    { producer: "api", consumer: "mobile", kind: "contract" },
    { producer: "@org/lib", consumer: "api", kind: "generated" },
  ])).toEqual({
    full: false,
    affected: [
      { project: "@org/lib", path: [lib] },
      { project: "api", path: [lib, api] },
      { project: "mobile", path: [lib, api, { project: "mobile", via: "contract" }] },
      { project: "web", path: [lib, { project: "web", via: "dependsOn" }] },
    ],
    excluded: [{ project: "other", reason: "No dependency path from any changed project" }],
  });
});

test("cycles terminate and diamond ties use code units after shortest distance", () => {
  const root = fixture({
    app: "dependsOn: [a, Z]", a: "dependsOn: [lib]", Z: "dependsOn: [lib]", lib: "dependsOn: [app]",
  });
  function path(scopes: string[]) {
    const result = explainAffectedProjects(root, scopes);
    if (result.full) throw new Error(result.reason);
    return result.affected.find(({ project }) => project === "app")?.path.map(step => step.project);
  }
  expect(path(["project:lib"])).toEqual(["lib", "Z", "app"]);
  expect(path(["project:lib", "project:a"])).toEqual(["a", "app"]);
  expect(path(["project:a", "project:Z", "project:a"])).toEqual(["Z", "app"]);
});

test("project files, workspace and caller edges are read anew", () => {
  const root = fixture({ lib: "", app: "# no dependencies\n" });
  const edges: ConsumerEdge[] = [{ producer: "lib", consumer: "app", kind: "contract" }];
  const read = () => explainAffectedProjects(root, ["project:lib"], edges);
  expect(read()).toMatchObject({ full: false, excluded: [] });
  edges.pop();
  expect(read()).toMatchObject({ excluded: [{ project: "app" }] });
  writeFileSync(join(root, "app/moon.yml"), "dependsOn: [lib]");
  expect(read()).toMatchObject({ full: false, excluded: [] });
  writeFileSync(join(root, ".moon/workspace.yml"), "projects: {app: app}");
  expect(read()).toMatchObject({ full: true, reason: expect.stringContaining("lib") });
});

test("shared, unknown or malformed scope and edge inputs require full verification", () => {
  const root = fixture({ lib: "{}" });
  for (const scope of ["repo:shared", "project:no", "project:%", "project:lib/feature:", "project:lib/foo", "lib"]) {
    expect(explainAffectedProjects(root, ["project:lib", scope])).toMatchObject({ full: true, reason: expect.any(String) });
  }
  for (const [producer, consumer] of [["lib", "missing"], ["missing", "lib"]] as const) {
    expect(explainAffectedProjects(root, ["project:lib"], [{ producer, consumer, kind: "generated" }]))
      .toMatchObject({ full: true, reason: expect.stringContaining("missing") });
  }
});

test("missing and unsupported metadata anywhere invalidates the graph", () => {
  const root = fixture({ lib: "{}", other: "{}" });
  const read = () => explainAffectedProjects(root, ["project:lib"]);
  const file = join(root, "other/moon.yml");
  for (const value of ["[", "null", "lib", "[{id: lib}]", "['#tag']", "[unknown]", "[1]"]) {
    writeFileSync(file, `dependsOn: ${value}`);
    expect(read()).toMatchObject({ full: true, reason: expect.any(String) });
  }
  rmSync(file);
  expect(read()).toMatchObject({ full: true, reason: expect.stringContaining("moon.yml") });
  for (const yaml of ["projects: [lib]", "projects: {lib: '*'}", "projects: {lib: ../lib}", "["]) {
    writeFileSync(join(root, ".moon/workspace.yml"), yaml);
    expect(read()).toMatchObject({ full: true, reason: expect.any(String) });
  }
});
