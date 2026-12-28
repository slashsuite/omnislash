import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGate } from "../../../apps/cli/src/commands/gate.ts";
import { assertHandoffCi } from "../src/commands/handoff-ci.ts";
import { checkLand, checkTarget, compareHeads } from "../src/land-guard.ts";

let repo: string;
const git = (...args: string[]) => execFileSync("git", args, {
  cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_EDITOR: "true" },
}).trim();
const write = (file: string, content: string) => writeFileSync(join(repo, file), content);
function commit(file: string, content: string) {
  write(file, content);
  git("add", ".");
  git("commit", "-qm", "fix(core): update " + file);
  return git("rev-parse", "HEAD");
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "target-merge-"));
  git("init", "-qb", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.org");
  git("remote", "add", "origin", ".");
  write("gate.json", JSON.stringify({ steps: [{ name: "verify", run: "verify" }] }));
  commit("dependency", "first\nsecond\nthird\nlast\n");
  git("switch", "-qc", "topic");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test("unchanged visual head survives an unrelated lint commit and clean shared dependency edits", async () => {
  const head = commit("dependency", "topic\nsecond\nthird\nlast\n");
  const shots = Array.from({ length: 2688 }, (_, id) => ({ id, passed: true }));
  const requests: string[] = [];
  const evidence = () => ({
    headRefOid: head, baseRefName: "main", mergeable: "MERGEABLE",
    statusCheckRollup: [
      { context: "PixelSlash", state: shots.every(s => s.passed) ? "SUCCESS" : "FAILURE" },
      { context: "review", state: "SUCCESS" },
      { context: "gate", state: "SUCCESS" },
    ],
  });
  const handoff = () => assertHandoffCi({
    branch: "topic", worktree: repo, headSha: git("rev-parse", "HEAD"), commitsPastMain: () => 1,
    sh: cmd => {
      if (cmd.slice(0, 3).join(" ") !== "gh pr list") requests.push(cmd.join(" "));
      return { ok: true, err: "", out: JSON.stringify([evidence()]) };
    },
  }, message => new Error(message));
  // This fixture checks full-gate reuse. An affected run must miss when the base moves.
  const gate = async () => {
    const affected = process.env.OB_GATE_AFFECTED;
    delete process.env.OB_GATE_AFFECTED;
    try {
      return await runGate(repo, { log: () => {}, runStep: async () => { requests.push("gate"); return 0; } });
    } finally {
      if (affected !== undefined) process.env.OB_GATE_AFFECTED = affected;
    }
  };
  expect((await gate()).cached).toBe(false);
  for (const [file, content] of [["lint", "rule"], ["dependency", "first\nsecond\nthird\ntarget\n"]] as const) {
    git("switch", "-q", "main");
    const tip = commit(file, content);
    git("switch", "-q", "topic");
    const result = checkTarget(repo, "main");
    expect(result).toMatchObject({ conflict: false, head, against: tip });
    expect(checkLand({ repo, against: tip, head, squash: true }).ok).toBe(true);
    expect((await gate()).cached).toBe(true);
    expect(handoff().kind).toBe("checked");
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("status", "--porcelain")).toBe("");
  }
  shots[2687]!.passed = false;
  expect(handoff).toThrow("PixelSlash");
  shots[2687]!.passed = true;
  expect(requests).toEqual(["gate"]);
  commit("new", "change");
  expect(handoff).toThrow("the two differ");
  expect((await gate()).cached).toBe(false);
});

test("the full guard checks the verified head and branch against release while release is checked out", () => {
  const base = git("rev-parse", "main");
  const head = commit("feature", "topic");
  git("switch", "-qc", "release", "main");
  const tip = commit("lint", "new rule");
  const result = Bun.spawnSync([
    "bun", join(import.meta.dir, "../src/land-guard.ts"), "--repo", repo,
    "--target", "release", "--head", head, "--branch", "topic", "--base", base,
    "--subject", "fix(core): keep the checked change",
  ], { env: { ...process.env, OB_BIN: "/nonexistent/test-ob" } });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain(`${head} merges cleanly into release at ${tip}`);
  expect(result.stdout.toString()).toContain("1 path(s) the land changes");
  expect(git("rev-parse", "HEAD")).toBe(tip);
});

test("a conflict on a non-default target needs resolution and a fresh head", () => {
  const head = commit("dependency", "topic\n");
  git("switch", "-qc", "release", "main");
  const tip = commit("dependency", "release\n");
  git("switch", "-q", "topic");
  expect(checkTarget(repo, "main").conflict).toBe(false);
  expect(checkTarget(repo, "release")).toMatchObject({ conflict: true, head, against: tip });
  expect(git("status", "--porcelain")).toBe("");
  expect(() => git("rebase", tip)).toThrow();
  write("dependency", "release\ntopic\n");
  git("add", "dependency");
  git("rebase", "--continue");
  const resolved = checkTarget(repo, "release");
  expect(resolved.conflict).toBe(false);
  expect(resolved.head).not.toBe(head);
  expect(git("show", "HEAD:dependency")).toBe("release\ntopic");
  expect(checkLand({ repo, against: tip, squash: true }).ok).toBe(true);
});

test("missing targets and merge errors are unknown even with a stale tracking ref", () => {
  git("update-ref", "refs/remotes/origin/gone", "HEAD");
  expect(() => checkTarget(repo, "gone")).toThrow("fetch");
  expect(() => compareHeads(repo, "missing", "HEAD")).toThrow("mergeability unknown");
});

test("250 simultaneous heads survive repeated target advances", async () => {
  const base = git("rev-parse", "main");
  // Build distinct branches in one import without checking out hundreds of worktrees.
  const branches = Array.from({ length: 250 }, (_, i) => `topic-${i}`);
  const input = branches.map((branch, i) => {
    const path = i < 125 ? "dependency" : branch;
    const content = i < 5 ? `first\nsecond\nthird\n${branch}\n` : `${branch}\nsecond\nthird\nlast\n`;
    return `commit refs/heads/${branch}\ncommitter Test <test@example.org> 1700000000 +0000\ndata ${branch.length}\n${branch}\nfrom ${base}\nM 100644 inline ${path}\ndata ${content.length}\n${content}\n\n`;
  }).join("");
  execFileSync("git", ["fast-import", "--quiet"], { cwd: repo, input });
  const refs = () => new Map(git("for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads/topic-*")
    .split("\n").map(line => line.split(" ") as [string, string]));
  const checked = refs();
  expect(checked.size).toBe(250);
  let conflicts = 0;
  let rebases = 0;
  let redundant = 0;
  const gate = () => runGate(repo, { log: () => {}, runStep: async () => 0 });
  git("switch", "-q", "topic-249");
  expect((await gate()).cached).toBe(false);
  for (const round of [1, 2, 3]) {
    git("switch", "-q", "main");
    const tip = round === 1 ? commit("dependency", "first\nsecond\nthird\ntarget\n") : commit("lint", String(round));
    const before = refs();
    for (const [branch, head] of before) {
      if (!compareHeads(repo, tip, head).conflict) continue;
      conflicts++;
      git("switch", "-q", branch);
      expect(() => git("rebase", tip)).toThrow();
      write("dependency", `first\nsecond\nthird\ntarget\n${branch}\n`);
      git("add", "dependency");
      git("rebase", "--continue");
      rebases++;
      const resolved = git("rev-parse", "HEAD");
      expect(resolved).not.toBe(head);
      expect(compareHeads(repo, tip, resolved).conflict).toBe(false);
      expect((await gate()).cached).toBe(false);
      checked.set(branch, resolved);
    }
    for (const branch of ["topic-249", "topic-0"]) {
      git("switch", "-q", branch);
      if (!(await gate()).cached) redundant++;
    }
    expect(refs()).toEqual(checked);
  }
  expect({ conflicts, rebases, redundant }).toEqual({ conflicts: 5, rebases: 5, redundant: 0 });
}, 30_000);
