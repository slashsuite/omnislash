import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readers, testArgs } from "./skill-test-groups.ts";

const root = join(import.meta.dir, "..");
const { projects } = Bun.YAML.parse(readFileSync(join(root, ".moon/workspace.yml"), "utf8")) as {
  projects: Record<string, string>;
};

for (const [id, groups] of Object.entries(readers)) {
  test(id + " runs every Bun test once, including new files, with separate reports", () => {
    const project = join(root, projects[id]!);
    const cwd = mkdtempSync(join(tmpdir(), "test-groups-"));
    try {
      // Replay the real suite's file names with cheap bodies. Let Bun perform discovery
      // on both sides, including exact-path filters, without executing live test code.
      const files = [...new Bun.Glob("**/*.test.ts").scanSync({ cwd: project })];
      files.push("new.spec.ts", "nested/test/" + groups.skills![0] + ".test.ts");
      for (const path of files) {
        mkdirSync(dirname(join(cwd, path)), { recursive: true });
        writeFileSync(join(cwd, path), 'import { test } from "bun:test"; test("runs", () => console.log(import.meta.path));');
      }
      function run(args: string[]) {
        const result = Bun.spawnSync([process.execPath, "test", ...args], { cwd });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        return result.stdout.toString().trim().split("\n").filter(line => line.startsWith(cwd));
      }
      const original = run(id === "cli-core" ? ["./"] : []);
      const selected = ["main", ...Object.keys(groups)].flatMap(group => {
        const args = testArgs(id, group, cwd);
        const paths = run(args);
        const report = group === "main" ? id : id + "-" + group;
        expect(readFileSync(join(cwd, report + ".xml"), "utf8")).toContain("<testsuite");
        return paths;
      });
      expect(selected.sort()).toEqual(original.sort());
      expect(new Set(selected).size).toBe(files.length);
      const names = Object.values(groups).flat();
      expect(new Set(names).size).toBe(names.length);
      for (const name of names) expect(files).toContain("test/" + name + ".test.ts");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
