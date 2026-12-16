import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverProjectScopes, type ScopeOverrides } from "../src/project-scopes.ts";

const roots: string[] = [];
function fixture(yaml?: string) {
  const root = mkdtempSync(join(tmpdir(), "project-scopes-"));
  roots.push(root);
  if (yaml !== undefined) {
    mkdirSync(join(root, ".moon"));
    writeFileSync(join(root, ".moon/workspace.yml"), yaml);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const workspace = `projects:
  repo: .
  app: apps/web
  'lib/a': apps/web/src/lib
`;

test("deepest segment wins across aliases and both rename endpoints", () => {
  const { scopeFor, renameScopes } = discoverProjectScopes(fixture(workspace));
  expect(scopeFor("README.md")).toBe("project:repo");
  expect(scopeFor("apps/website")).toBe("project:repo");
  expect(scopeFor("./apps//web/src/lib/../main.ts")).toBe("project:app");
  expect(renameScopes("apps\\web\\src\\lib\\old.ts", "apps/web/new.ts"))
    .toEqual(["project:lib%2Fa", "project:app"]);
  expect(renameScopes("a", "b")).toEqual(["project:repo", "project:repo"]);
});

test("stable feature and producer IDs across independent checkouts", () => {
  const overrides: ScopeOverrides = {
    features: [{ path: "./apps/web/src/", project: "app", name: "ui/a:b" }],
    generated: [
      { path: "apps/web/dist", project: "lib/a" },
      { path: "apps/web/dist/ui.js", project: "app", feature: "ui/a:b" },
    ],
  };
  for (const root of [fixture(workspace), fixture(workspace)]) {
    const { scopeFor } = discoverProjectScopes(root, overrides);
    expect(scopeFor("apps/web/src/main")).toBe("project:app/feature:ui%2Fa%3Ab");
    expect(scopeFor("apps/web/src/lib")).toBe("project:lib%2Fa");
    expect(scopeFor("apps/web/dist/api.js")).toBe("project:lib%2Fa");
    expect(scopeFor("apps/web/dist/ui.js")).toBe("project:app/feature:ui%2Fa%3Ab");
  }
});

test("unknown paths and conflicting normalized roots remain shared", () => {
  const { scopeFor } = discoverProjectScopes(fixture("projects: {a: apps/x, b: ./apps/x/, c: apps/y}"));
  expect(scopeFor("apps/x/index")).toBe("repo:shared");
  expect(scopeFor("apps/y")).toBe("project:c");
  expect(scopeFor("README.md")).toBe("repo:shared");
});

test("reject escapes and absolute paths even with a root project", () => {
  const { scopeFor } = discoverProjectScopes(fixture(workspace));
  for (const path of ["", "../apps/web", "x/../../apps/web", "/apps/web", "C:\\apps", "\\\\host\\share"]) {
    expect(scopeFor(path)).toBe("repo:shared");
  }
});

test("standalone and package-only workspaces remain shared", () => {
  const root = fixture();
  expect(discoverProjectScopes(root).scopeFor("main.ts")).toBe("repo:shared");
  writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["apps/*"] }));
  expect(discoverProjectScopes(root).scopeFor("apps/web")).toBe("repo:shared");
});

test("malformed or unsupported metadata never leaves a partial mapping", () => {
  for (const yaml of ["projects: [", "{}", "projects: ['apps/*']", "projects: {repo: ., x: '../x'}",
    "projects: {repo: ., x: 'apps/*'}", "projects: {sources: {app: apps/web}}"]) {
    expect(discoverProjectScopes(fixture(yaml)).scopeFor("apps/web")).toBe("repo:shared");
  }
});

test("conflicting outputs and invalid feature ownership fail closed", () => {
  const root = fixture(workspace);
  expect(discoverProjectScopes(root, { generated: [
    { path: "out", project: "app" }, { path: "./out", project: "lib/a" },
  ] }).scopeFor("out/file")).toBe("repo:shared");
  expect(discoverProjectScopes(root, { features: [
    { path: "apps/web", project: "app", name: "all" },
  ] }).scopeFor("README.md")).toBe("repo:shared");
  expect(discoverProjectScopes(root, { features: [
    { path: "apps/web/src/lib", project: "app", name: "wrong" },
  ] }).scopeFor("apps/web/src/lib")).toBe("repo:shared");
});

test("generated ownership respects deeper roots, ties and declared producers", () => {
  const root = fixture(workspace);
  const { scopeFor } = discoverProjectScopes(root, { generated: [
    { path: "apps", project: "lib/a" },
    { path: "apps/web/src/lib", project: "app" },
  ] });
  expect(scopeFor("apps/output")).toBe("project:lib%2Fa");
  expect(scopeFor("apps/web/main")).toBe("project:app");
  expect(scopeFor("apps/web/src/lib/main")).toBe("repo:shared");
  expect(discoverProjectScopes(root, { generated: [
    { path: "out", project: "app", feature: "unknown" },
  ] }).scopeFor("out")).toBe("repo:shared");
});
