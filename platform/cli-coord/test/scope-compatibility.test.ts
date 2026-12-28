import { expect, test } from "bun:test";
import { projectScope } from "../src/build-scope.ts";
import { scopeCompatibility, type ScopeGraph } from "../src/scope-compatibility.ts";
import { sharedPaths } from "../src/spinoff-overlap.ts";

const empty = { version: 1, reads: [], writes: [], deletes: [], moves: [], generators: [], resources: [], changes: [], consumes: [], compatibility: "additive" };
const scope = (patch: object, check = patch) => projectScope({ ...empty, ...patch }, { ...empty, ...check });
const graph: ScopeGraph = {
  owner: path => path.startsWith("unknown/") ? "repo:shared" : "project:" + path.split("/")[0],
  impact: projects => projects.length ? { full: false, affected: projects.includes("project:lib") ? [{ project: "app" }] : [] } : { full: true, reason: "missing producer" },
};
const write = (path: string) => ({ writes: [path] });
const read = (path: string) => ({ reads: [path] });

for (const [name, a, b, verdict, detail] of [
  ["independent features", write("app/a"), write("app/b"), "start"],
  ["shared read", read("app/a"), read("app/a"), "start"],
  ["name boundaries", write("app/a"), read("app/ab"), "start"],
  ["directory delete", { deletes: ["app/old/"] }, write("app/old/a.ts"), "wait", "app/old/a.ts"],
  ["directory read", read("app/old"), write("app/old/a.ts"), "wait", "app/old/a.ts"],
  ["unknown breaking producer", { compatibility: "breaking", changes: ["api:x"] }, write("app/b"), "needs_refinement", "missing producer"],
  ["same write", write("./app//a"), write("app\\a"), "wait", "app/a"],
  ["delete", { deletes: ["app/a"] }, read("app/a"), "wait", "app/a"],
  ["move source", { moves: [{ from: "app/a", to: "app/b" }] }, write("app/a"), "wait", "app/a"],
  ["move destination", { moves: [{ from: "app/a", to: "app/b" }] }, read("app/b"), "wait", "app/b"],
  ["generated", { generators: [{ id: "types", outputs: ["app/a"] }] }, read("app/a"), "wait", "app/a"],
  ["exclusive database", { resources: ["database:a"] }, { resources: ["database:a"] }, "wait", "database:a"],
  ["resource boundary", { resources: ["database:a"] }, { resources: ["database:ab"] }, "start"],
  ["breaking contract", { compatibility: "breaking", changes: ["api:x"] }, { consumes: ["api:x"] }, "wait", "api:x"],
  ["breaking dependency", { compatibility: "breaking", ...write("lib/api") }, write("app/ui"), "wait", "project:app"],
  ["additive dependency", write("lib/api"), write("app/ui"), "start"],
  ["manifest", write("package.json"), write("app/a"), "wait", "package.json"],
  ["moon", write(".moon/tasks/base.yml"), write("app/a"), "wait", ".moon/tasks/base.yml"],
  ["nested manifest", write("app/package.json"), write("app/a"), "start"],
  ["migration", write("app/db/migrations/a.sql"), write("app/b"), "wait", "app/db/migrations/a.sql"],
  ["migration owner boundary", write("app/migrations/a.sql"), write("app2/migrations/b.sql"), "start"],
  ["unknown ownership", write("unknown/migrations/a.sql"), write("app/b"), "needs_refinement", "unknown/migrations/a.sql"],
  ["uncertain", { compatibility: "unknown" }, write("app/b"), "needs_refinement", "unknown"],
] as const) {
  test(name, () => {
    for (const [left, right] of [[a, b], [b, a]] as const) {
      const result = scopeCompatibility(scope(left), [{ id: 3, scope: scope(right) }], graph);
      expect(result.verdict).toBe(verdict);
      if (detail) expect(result.reasons.join()).toContain(detail);
    }
  });
}

test("known blockers win over incomplete and legacy inputs, retaining sorted evidence", () => {
  const incoming = projectScope({ version: 1, writes: ["app/a"] }, undefined);
  const rows = [
    { id: 11, scope: scope({}, read("app/a")) },
    { id: 4, scope: { reason: "missing check" } },
    { id: 2, scope: scope(write("app/a")) },
  ];
  const result = scopeCompatibility(incoming, rows, graph);
  expect(result.verdict).toBe("wait");
  expect(result.blockingRowIds).toEqual([2, 11]);
  expect(result.reasons).toContain("row #4: missing check");
  expect(result.reasons).toEqual([...new Set(result.reasons)].sort());
  expect(result).toEqual(scopeCompatibility(incoming, rows.reverse(), graph));
  expect(scopeCompatibility(incoming, [], graph).verdict).toBe("needs_refinement");
});

test("a failed graph lookup cannot authorize a start", () => {
  expect(scopeCompatibility(scope(write("app/a")), [], {
    ...graph, impact: () => ({ full: true, reason: "invalid dependency" }),
  }).verdict).toBe("needs_refinement");
});

test("lockfiles ignored by file warnings still block scope compatibility", () => {
  expect(sharedPaths(["bun.lock"], ["bun.lock"])).toEqual([]);
  expect(scopeCompatibility(scope(write("bun.lock")), [{ id: 7, scope: scope(write("app/a")) }], graph))
    .toEqual({ verdict: "wait", reasons: ["row #7: workspace write bun.lock"], blockingRowIds: [7] });
});
