import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readers } from "./skill-test-groups.ts";
import ts from "typescript";
import { explainAffectedProjects } from "../platform/cli-coord/src/project-graph.ts";

const root = resolve(import.meta.dir, "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
function output(...cmd: string[]) {
  const result = Bun.spawnSync(cmd, { cwd: root });
  if (result.exitCode) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}
const files = new Set(output("git", "ls-files", "-z").split("\0").filter(Boolean));
const workspace = Bun.YAML.parse(read(".moon/workspace.yml")) as {
  projects: Record<string, string>;
  hasher: { ignorePatterns: string[] };
};
const projects = Object.entries(workspace.projects);
const owner = (path: string) => projects.find(([, dir]) => path.startsWith(dir + "/"))?.[0] ?? "repo";

// Ask Moon to expand inheritance, task overrides and workspace-relative paths.
type Inputs = { args?: string[]; deps?: { target: string }[]; inputFiles?: Record<string, unknown>; inputGlobs?: Record<string, unknown> };
const { tasks } = JSON.parse(output("bunx", "moon", "query", "tasks")) as {
  tasks: Record<string, Record<string, Inputs>>;
};
function matches(task: Inputs) {
  const patterns = Object.keys(task.inputGlobs ?? {});
  const include = patterns.filter(p => !p.startsWith("!")).map(p => new Bun.Glob(p));
  const exclude = patterns.filter(p => p.startsWith("!")).map(p => new Bun.Glob(p.slice(1)));
  return (file: string) => (Object.hasOwn(task.inputFiles ?? {}, file) || include.some(g => g.match(file))) &&
    !exclude.some(g => g.match(file));
}

test("the workspace has string dependencies and no cycles", () => {
  expect(explainAffectedProjects(root, ["project:cli"])).toMatchObject({ full: false });
  function visit(id: string, path: string[]) {
    if (path.includes(id)) throw new Error([...path, id].join(" -> "));
    const config = Bun.YAML.parse(read(join(workspace.projects[id]!, "moon.yml"))) as { dependsOn?: string[] };
    for (const dep of config.dependsOn ?? []) visit(dep, [...path, id]);
  }
  for (const [id] of projects) visit(id, []);
});

test("tracked ignore rules cover files and directory contents in the Moon hasher", () => {
  const ignored = workspace.hasher.ignorePatterns.map(p => new Bun.Glob(p));
  for (const file of files) {
    if (!/(^|\/)\.gitignore$/.test(file)) continue;
    for (const rule of read(file).split(/\r?\n/)) {
      if (!rule || rule.startsWith("#")) continue;
      const name = rule.replace(/\/$/, "").replaceAll("*", "example");
      for (const prefix of name.includes("/") ? [""] : ["", "nested"]) {
        const path = join(dirname(file), prefix, name);
        for (const probe of rule.endsWith("/") ? [path + "/child"] : [path, path + "/child"]) {
          if (!ignored.some(g => g.match(probe))) throw new Error(file + " missing ignore for " + probe);
        }
      }
    }
  }
});

const sources = [...files].filter(f => /\.tsx?$/.test(f));
const imports = new Map<string, string[]>();
const reads = new Map<string, Set<string>>();
function scan(file: string) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest);
  const deps: string[] = [];
  const paths = new Set<string>();
  // Resolve literal paths and simple aliases rooted at the module, without
  // treating a fixture named "root" as a checkout.
  const aliases = new Map([["import.meta.dir", dirname(file)], ["import.meta.dirname", dirname(file)]]);
  function pathOf(expr: ts.Expression): string | undefined {
    if (ts.isStringLiteralLike(expr)) return expr.text;
    if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) return aliases.get(expr.getText(source));
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = pathOf(expr.left), right = pathOf(expr.right);
      if (left !== undefined && right !== undefined) return left + right;
    }
    if (ts.isTemplateExpression(expr) && expr.templateSpans.length === 1) {
      const span = expr.templateSpans[0]!;
      const value = pathOf(span.expression);
      if (value !== undefined) return expr.head.text + value + span.literal.text;
    }
    if (ts.isNewExpression(expr) && expr.expression.getText(source) === "URL" && expr.arguments?.[1]?.getText(source) === "import.meta.url") {
      const value = pathOf(expr.arguments[0]!);
      if (value) return join(dirname(file), value);
    }
    if (ts.isCallExpression(expr) && /^(?:path\.)?(join|resolve)$/.test(expr.expression.getText(source))) {
      const parts = expr.arguments.map(pathOf);
      if (parts.every((v): v is string => v !== undefined)) return join(...parts);
    }
  }
  function visit(node: ts.Node) {
    const spec = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier :
      ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal :
      ts.isCallExpression(node) && ["import", "require"].includes(node.expression.getText(source)) ? node.arguments[0] : undefined;
    if (spec && ts.isStringLiteralLike(spec) && spec.text.startsWith(".")) {
      const base = join(dirname(file), spec.text).replace(/\.js$/, "");
      const target = [base, base + ".ts", base + ".tsx", base + "/index.ts", base + "/index.tsx"].find(p => files.has(p));
      if (target) deps.push(target);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const value = pathOf(node.initializer);
      if (value !== undefined) aliases.set(node.name.text, value);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isBinaryExpression(node) || ts.isTemplateExpression(node)) {
      const readCall = ts.isCallExpression(node) && /^(?:fs\.|Bun\.)?(?:file|readFileSync|readFile|existsSync|copyFileSync|cpSync)$/.test(node.expression.getText(source));
      const value = pathOf(readCall && node.arguments[0] ? node.arguments[0] : node);
      if (value) {
        const path = join(value);
        if (files.has(path)) paths.add(path);
        else if (readCall && files.has(join(workspace.projects[owner(file)]!, path))) paths.add(join(workspace.projects[owner(file)]!, path));
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  imports.set(file, deps);
  reads.set(file, paths);
}

test("Moon covers project sources, transitive imports and external reads", () => {
  for (const file of sources) scan(file);
  // Directory walks, helper functions and paths assembled at runtime.
  const extra: Record<string, string[]> = {
    cli: [".github/workflows/*.yml", ".moon/workspace.yml", "gate.json", "platform/cli-*/src/**/*"],
    "cli-db": ["ops/postgres/**/*"],
    "cli-core": ["ops/{client,credentials,deploy,jobs,services}/**/*", "apps/cli/{README.md,CHANGELOG.md,docs/*.md}"],
    "cli-coord": ["apps/cli/{README.md,CHANGELOG.md,docs/*.md}", ".githooks/pre-push"],
    "state-machine": ["docs/role-state-machine.{json,mmd}"],
    repo: ["**/moon.yml", ".moon/tasks/*.yml", ".moon/workspace.yml", "**/.gitignore", "**/package.json", "**/bunfig.toml", "**/*.ts", "**/*.tsx"],
  };
  const missing = new Set<string>();
  for (const [id] of projects) {
    const own = sources.filter(file => owner(file) === id && (id !== "repo" || file.startsWith("scripts/")));
    function dependencies(entry: string[]) {
      const required = new Set(entry);
      for (const file of required) {
        for (const dep of imports.get(file) ?? []) required.add(dep);
      }
      return required;
    }
    const groups = readers[id];
    const partition = new Map<string, string>();
    for (const [group, names] of Object.entries(groups ?? {})) {
      for (const name of names) partition.set(join(workspace.projects[id]!, "test", name + ".test.ts"), group);
    }
    const build = dependencies(own.filter(file => !/\/(test|e2e)\/|\.(test|vitest)\.tsx?$/.test(file)));
    const bunfig = join(workspace.projects[id]!, "bunfig.toml");
    const config = files.has(bunfig) ? Bun.TOML.parse(read(bunfig)) as { test?: { preload?: string[] } } : {};
    const preloads = (config.test?.preload ?? []).map(path => join(dirname(bunfig), path));
    for (const [name, task] of Object.entries(tasks[id]!)) {
      const leaf = groups && name.startsWith("test-");
      if (groups && name === "test") continue; // Dependency-only aggregate.
      if (!leaf && !["test", "lint", "typecheck", "build", "build-storybook"].includes(name)) continue;
      const covers = matches(task);
      function check(file: string) {
        if (!covers(file)) missing.add(id + ":" + name + " misses " + file);
      }
      check(".bun-version");
      for (const file of own) check(file);
      const entries = leaf ? own.filter(f => (partition.get(f) ?? "main") === name.slice(5)) : own;
      const required = dependencies(entries);
      for (const file of name.startsWith("build") ? build : required) check(file);
      if (!leaf && name !== "test") continue;
      if (leaf) check("scripts/skill-test-groups.ts");
      for (const file of dependencies(preloads)) check(file);
      for (const file of leaf ? required : sources.filter(f => owner(f) === id)) {
        for (const path of reads.get(file)!) if (owner(path) !== id || id === "repo") {
          // Importing the command table only constructs liveDeps callbacks. Only
          // the review runner test calls them. gate-log injects its own doubles.
          if (file === "apps/cli/src/review-run.ts" && path.startsWith("skills/ob-skeptical-review/") &&
              !(id === "cli" && name === "test-tools")) continue;
          if (owner(file) === id || path.startsWith("skills/")) check(path);
        }
      }
      for (const pattern of extra[id] ?? []) {
        const glob = new Bun.Glob(pattern);
        for (const file of files) if (glob.match(file)) check(file);
      }
    }
  }
  expect([...missing].slice(0, 30)).toEqual([]);
}, 30000);

test("dynamic skill reads belong to the selected test group", () => {
  function check(id: string, entry: string, paths: string[]) {
    const group = Object.entries(readers[id]!).find(([, names]) => names.includes(entry))?.[0];
    expect(group, entry).toBe("skills");
    const covers = matches(tasks[id]!["test-" + group]!);
    for (const path of paths) expect(covers("skills/" + path), entry + " needs " + path).toBe(true);
  }
  const discovered = ["new-skill/SKILL.md", "new-skill/agents/openai.yaml"];
  check("cli", "skill-catalog", [...discovered, "README.md"]);
  for (const entry of ["client-parity", "client-roles"]) check("cli-core", entry, discovered);
  for (const entry of ["admission-guidance", "spike-guidance"]) {
    const names = ["architect", "going-to-bed", "spinoff", "sentinel", "good-morning", "spinoff-handoff", "land"];
    check("cli-coord", entry, names.map(name => "ob-" + name + "/SKILL.md"));
  }
  const role = matches(tasks["state-machine"]!.test!);
  for (const [, path] of read("platform/state-machine/src/role.ts").matchAll(/source: "(skills\/[^"#]+)#/g)) {
    expect(role(path!), path).toBe(true);
  }
  for (const id of Object.keys(readers)) {
    for (const name of ["test-main", "lint", "typecheck"]) {
      expect(matches(tasks[id]![name]!)("skills/ob-babysit-pr/SKILL.md"), id + ":" + name).toBe(false);
    }
  }
});

test("full and affected gates reach every partition", () => {
  const gate = JSON.parse(read("gate.json")).steps[0].run.split(" ") as string[];
  for (const [id, groups] of Object.entries(readers)) {
    const leaves = ["main", ...Object.keys(groups)];
    expect(tasks[id]!.test!.deps?.map(d => d.target).sort()).toEqual(leaves.map(g => id + ":test-" + g).sort());
    for (const group of leaves) {
      const name = "test-" + group;
      expect(gate).toContain(":" + name);
      expect(tasks[id]![name]!.args).toEqual(["../../scripts/skill-test-groups.ts", group]);
    }
  }
});
