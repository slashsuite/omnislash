import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBody, checkDiff, checkMessage, checkPaths, checkRange, MissingBaseError } from "./check-refs.ts";

// Refs are built at run time so this file carries none for the check to find.
const ref = (prefix: string, n: number) => `${prefix}-${n}`;
const A = ref("OS", 365);
const B = ref("OS", 366);
const C = ["ob", 1234].join(" ");

function diffOf(file: string, start: number, lines: string[]): string {
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -0,0 +${start},${lines.length} @@`, ...lines].join("\n");
}

describe("checkMessage", () => {
  test("refuses a pull request title that ends with a ref", () => {
    const r = checkMessage("pull request title", `feat(cli): project secrets with grant-checked routes (${A})`);
    expect(r.hits).toEqual([{ where: "pull request title", ref: A }]);
  });

  test("refuses a commit subject with a ref", () => {
    const r = checkMessage("commit message", `fix(cli): ${B} rotation lists the secrets read\n\nbody`);
    expect(r.hits).toEqual([{ where: "commit message line 1", ref: B }]);
  });

  test("refuses a ref in the body, and the ob form", () => {
    const r = checkMessage("commit message", `feat(cli): env commands\n\nAs asked in ${C}.`);
    expect(r.hits).toEqual([{ where: "commit message line 3", ref: C }]);
  });

  test("a generic example prefix passes", () => {
    expect(checkMessage("pull request title", "feat(cli): parse refs like APP-12 and XX-1").hits).toEqual([]);
  });

  test("in the editor, git's comment lines and the scissors section are not read; in a stored message they are", () => {
    const msg = `feat(cli): env\n# On branch ${A}\n# ------------------------ >8 ------------------------\n+ ${B}`;
    expect(checkMessage("commit message", msg, { fromEditor: true }).hits).toEqual([]);
    expect(checkMessage("commit", msg).hits.map((h) => h.ref)).toEqual([A, B]);
  });

  test("a refs-allowed comment does not let a ref into the title", () => {
    expect(checkMessage("pull request title", `feat(cli): x ${A} # refs-allowed`, { allowMarker: false }).hits).toHaveLength(1);
  });
});

describe("verdict lines", () => {
  test("a State:, Gate: or Visual: line in a message is refused, and a refs-allowed comment does not excuse it", () => {
    const r = checkMessage("commit message", "feat(cli): x\n\nState: landable # refs-allowed\n- Gate: green\nVisual: none");
    expect(r.hits).toEqual([
      { where: "commit message line 3", ref: "State:", kind: "verdict" },
      { where: "commit message line 4", ref: "Gate:", kind: "verdict" },
      { where: "commit message line 5", ref: "Visual:", kind: "verdict" },
    ]);
    expect(checkMessage("commit message", "feat(cli): x\n\nThe State: line is gone.").hits).toEqual([]);
  });

  test("a body is read for verdict lines, not refs, and a Dependabot body is skipped", () => {
    expect(checkBody(`Adds x.\r\n\r\nGate: green`, "someone").hits).toEqual([{ where: "pull request body line 3", ref: "Gate:", kind: "verdict" }]);
    expect(checkBody(`Adds x for ${A}.`, "someone").hits).toEqual([]);
    expect(checkBody("State: landable", "dependabot[bot]").hits).toEqual([]);
  });

  test("--body reads PR_BODY and PR_AUTHOR, and its failure names the verdict line, not a ref", () => {
    const run = (env: Record<string, string>) => {
      const r = Bun.spawnSync(["bun", join(import.meta.dir, "check-refs.ts"), "--body"], { env: { PATH: process.env.PATH ?? "", ...env }, stdout: "pipe", stderr: "pipe" });
      return { code: r.exitCode, err: r.stderr.toString() };
    };
    const bad = run({ PR_BODY: "State: landable", PR_AUTHOR: "someone" });
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("verdict line State:");
    expect(bad.err).toContain("ob spinoff state");
    expect(bad.err).not.toContain("tracker ref");
    expect(run({ PR_BODY: "" }).code).toBe(0);
    expect(run({ PR_BODY: "State: landable", PR_AUTHOR: "dependabot[bot]" }).code).toBe(0);
    expect(run({}).code).toBe(2);
  });
});

describe("checkDiff", () => {
  test("refuses an added code line, naming file, line and ref", () => {
    const r = checkDiff(diffOf("apps/cli/src/env.ts", 10, ["+const x = 1;", `+// ${A}: rotate on revoke`]));
    expect(r.hits).toEqual([{ where: "apps/cli/src/env.ts:11", ref: A }]);
  });

  test("context and removed lines are not read", () => {
    const diff = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -4,3 +4,3 @@",
      ` // ${A} context`,
      `-// ${B} removed`,
      "+// renamed by what it does",
    ].join("\n");
    expect(checkDiff(diff).hits).toEqual([]);
  });

  test("a line ending with a refs-allowed comment is skipped and counted", () => {
    const r = checkDiff(
      diffOf("a.ts", 1, [`+const k = "${A}"; // refs-allowed`, `+# ${A} # refs-allowed`, `+<p>${A}</p> <!-- refs-allowed -->`]),
    );
    expect(r).toEqual({ hits: [], allowed: 3 });
  });

  test("an added line that starts with ++ is read as a line, not a file header", () => {
    expect(checkDiff(diffOf("n.md", 1, [`+++ ${A} note`, "+ok"])).hits).toEqual([{ where: "n.md:1", ref: A }]);
  });

  test("a ref the hunk's removed line already carried is not new; one added beside it is", () => {
    const diff = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -4 +4 @@",
      `-// ${A}: old wording`,
      `+// ${A}: new wording, see ${B}`,
      "@@ -9 +9 @@",
      `-// ${B}`,
      "+// moved",
      "@@ -20,0 +20 @@",
      `+// ${A} again`,
    ].join("\n");
    expect(checkDiff(diff).hits).toEqual([
      { where: "a.ts:4", ref: B },
      { where: "a.ts:20", ref: A },
    ]);
  });

  test("APP-12 passes", () => {
    expect(checkDiff(diffOf("a.ts", 1, ['+const ticket = "APP-12";'])).hits).toEqual([]);
  });
});

describe("checkPaths", () => {
  test("refuses an added file named after its ticket", () => {
    expect(checkPaths(["apps/cli/test/foo-os365.test.ts"], new Set(["apps", "apps/cli", "apps/cli/test"]))).toEqual([
      { where: "apps/cli/test/foo-os365.test.ts (file name)", ref: "os365" },
    ]);
  });

  test("a ref between dots is refused, the final extension is not read", () => {
    expect(checkPaths(["test/secrets.os365.test.ts", "scripts/install.ps1"], new Set(["test", "scripts"])).map((h) => h.ref)).toEqual(["os365"]);
  });

  test("a new file in a directory that already exists on the base passes", () => {
    expect(checkPaths(["docs/screenshots/os-186/new.png"], new Set(["docs", "docs/screenshots", "docs/screenshots/os-186"]))).toEqual([]);
  });

  test("outside test/ and docs/ a name needs the upper case prefix and a dash, or two or more digits", () => {
    const up = ref("OS", 1);
    const ok = ["docs-site/ac1-dashboard.png", "apps/ac1-dashboard/test/a.ts", "apps/web/ui2-dark.png", "apps/web/ss-1.png", "scripts/install.ps1.tmpl", "apps/web/fs1.example"];
    expect(checkPaths(ok, new Set())).toEqual([]);
    expect(checkPaths(["apps/web/os365-flow.ts", `apps/web/${up}.ts`, `apps/web/${up}.ts.tmpl`], new Set()).map((h) => h.ref)).toEqual(["os365", up, up]);
  });

  test("a plain extension is dropped but a ref in the extension place is read, after .tmpl or .example", () => {
    const up = ref("OS", 12);
    expect(checkPaths([`apps/web/foo.${up}.tmpl`, `apps/web/x.${up}.example`, `apps/web/y.${up}`], new Set()).map((h) => h.ref)).toEqual([up, up, up]);
  });

  test("under test/ or docs/ any case and any number of digits is refused", () => {
    expect(checkPaths(["test/ss-1.png", "apps/cli/docs/ui2-dark.png", "test/install.ps1.tmpl", "docs/env.example"], new Set()).map((h) => h.ref)).toEqual(["ss-1", "ui2"]);
  });

  test("ordinary names pass", () => {
    expect(checkPaths(["scripts/test1.ts", "apps/cli/src/status-ui.ts", "h264.ts", "scripts/install.ps1"], new Set())).toEqual([]);
  });
});

describe("pull request title workflow", () => {
  const workflow = (name: string) => Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", ".github", "workflows", name), "utf8")) as any;

  test("the required gate job checks the title, its own workflow checks it again on every edit, and a title edit does not re-run the gate", () => {
    const title = workflow("pr-title.yml");
    expect(title.on.pull_request.types).toContain("edited");
    expect(title.concurrency.group).toContain("pull_request.number");
    expect(JSON.stringify(title.jobs)).toContain("check-refs.ts --title");
    const ci = workflow("ci.yml");
    expect(ci.on.pull_request.types).not.toContain("edited");
    expect(JSON.stringify(ci.jobs.gate)).toContain("check-refs.ts --title");
  });

  test("both jobs check the body, passed by the environment only", () => {
    for (const job of [workflow("ci.yml").jobs.gate, workflow("pr-title.yml").jobs.title]) {
      const step = job.steps.find((s: { run?: string }) => s.run === "bun scripts/check-refs.ts --body");
      expect(step.env).toEqual({ PR_BODY: "${{ github.event.pull_request.body }}", PR_AUTHOR: "${{ github.event.pull_request.user.login }}" });
      expect(job.steps.some((s: { run?: string }) => s.run?.includes("github.event"))).toBe(false);
    }
  });
});

describe("checkRange", () => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "check-refs-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  };
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.ts"), `// ${A}: already on main\nexport const a = 1;\n`);
  git("add", "-A");
  git("commit", "-qm", `feat(cli): base with an old ${B} in its message`);
  git("checkout", "-qb", "topic");

  test("an existing ref on an unchanged line and a clean commit pass", () => {
    writeFileSync(join(dir, "a.ts"), `// ${A}: already on main\nexport const a = 2;\n`);
    git("commit", "-qam", "fix(cli): bump a");
    expect(checkRange(dir, "main")).toEqual({ hits: [], allowed: 0 });
  });

  test("an added line, an added file and a commit subject with refs are each named", () => {
    mkdirSync(join(dir, "test"));
    writeFileSync(join(dir, "test", "foo-os365.test.ts"), "export {};\n");
    writeFileSync(join(dir, "b.ts"), `// ${A}: new\n`);
    git("add", "-A");
    git("commit", "-qm", `feat(cli): more (${B})`);
    const hits = checkRange(dir, "main").hits.map((h) => `${h.where.replace(/commit \w+/, "commit")} ${h.ref}`);
    expect(hits.sort()).toEqual([`b.ts:1 ${A}`, `commit ${B}`, "test/foo-os365.test.ts (file name) os365"].sort());
  });

  test("a verdict line in a commit on the branch is named", () => {
    git("commit", "-q", "--allow-empty", "-m", "feat(cli): y\n\nGate: green");
    expect(checkRange(dir, "main").hits.filter((h) => h.kind === "verdict").map((h) => h.ref)).toEqual(["Gate:"]);
  });

  test("a non-ASCII path is named as itself", () => {
    mkdirSync(join(dir, "docs"));
    writeFileSync(join(dir, "docs", "r\u00e9sum\u00e9-os367.md"), `${A}\n`);
    git("add", "-A");
    git("commit", "-qm", "docs(cli): notes");
    const where = checkRange(dir, "main").hits.map((h) => h.where);
    expect(where).toContain("docs/r\u00e9sum\u00e9-os367.md:1");
    expect(where).toContain("docs/r\u00e9sum\u00e9-os367.md (file name)");
  });

  test("a merge commit's message is not read", () => {
    const D = ref("OS", 368);
    git("checkout", "-q", "main");
    writeFileSync(join(dir, "c.ts"), "export const c = 1;\n");
    git("add", "-A");
    git("commit", "-qm", "feat(cli): c");
    git("checkout", "-q", "topic");
    git("merge", "-q", "--no-ff", "-m", `Merge main for ${D}`, "main");
    expect(checkRange(dir, "main").hits.map((h) => h.ref)).not.toContain(D);
  });

  test("a base that is not in the clone throws a one-line hint, and the CLI prints it without a stack", () => {
    expect(() => checkRange(dir, "origin/main")).toThrow(MissingBaseError);
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "check-refs.ts"), "--base", "origin/main"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toBe("check-refs: origin/main is not in this clone: run git fetch origin main and check again\n");
  });
});
