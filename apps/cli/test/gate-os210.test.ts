// OS-210: `ob gate run` runs the repo's gate.json, caches by HEAD sha plus the file's hash, and CI runs the same file.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gateEnv, gateLine, parseGateFile, runGate, type GateStep } from "../src/commands/gate.ts";
import { planExecution } from "../src/remote.ts";

const REPO = join(import.meta.dir, "../../..");

let dir: string;
const git = (...args: string[]) => {
  const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return p.stdout.toString().trim();
};
const GATE = JSON.stringify({ steps: [{ name: "a", run: "true" }, { name: "b", run: "true", env: { X: "1" } }] });

beforeEach(() => {
  dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "ob-gate-"));
  git("init", "-q");
  writeFileSync(join(dir, "gate.json"), GATE);
  git("add", "-A");
  git("commit", "-qm", "init");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function counting(codes: Record<string, number> = {}) {
  const ran: GateStep[] = [];
  return { ran, runStep: async (s: GateStep) => (ran.push(s), codes[s.name] ?? 0) };
}
const quiet = { log: () => {} };

describe("gate.json", () => {
  test("parses steps with env, and refuses an empty list, a missing run, a repeated name and a non-string env", () => {
    expect(parseGateFile(GATE)).toEqual([{ name: "a", run: "true" }, { name: "b", run: "true", env: { X: "1" } }]);
    expect(() => parseGateFile("{")).toThrow("not JSON");
    expect(() => parseGateFile('{"steps":[]}')).toThrow("non-empty");
    expect(() => parseGateFile('{"steps":[{"name":"a"}]}')).toThrow("needs a \"run\"");
    expect(() => parseGateFile('{"steps":[{"name":"a","run":"x"},{"name":"a","run":"y"}]}')).toThrow("twice");
    expect(() => parseGateFile('{"steps":[{"name":"a","run":"x","env":{"A":1}}]}')).toThrow("env");
  });

  type Step = { env?: Record<string, string>; with?: Record<string, string>; uses?: string; run?: string; name?: string; if?: string; "continue-on-error"?: boolean };
  type Job = { steps: Step[]; if?: string; "continue-on-error"?: boolean };
  function workflow(file: string) {
    return Bun.YAML.parse(readFileSync(join(REPO, ".github/workflows", file), "utf8")) as {
      on: Record<string, unknown>;
      permissions: Record<string, string>;
      jobs: Record<string, Job>;
    };
  }

  const ci = workflow("ci.yml");
  const report = workflow("audit.yml");
  const gate = ci.jobs.gate!;
  const audit = report.jobs.audit!;
  const local = readFileSync(join(REPO, "gate.json"), "utf8");
  const gateCommand = "bun apps/cli/src/index.ts gate run";
  const auditCommand = "bun run audit";

  test("CI runs the local gate after cache setup and install", () => {
    const steps = parseGateFile(local);
    expect(steps.map((s) => s.name)).toEqual(["moon", "state-machine", "workflows", "refs", "knip"]);
    expect(steps.some((s) => /\baudit\b/.test(s.run))).toBe(false);
    expect(gate.if).toBeUndefined();
    expect(gate.steps.flatMap((s) => s.run ?? [])).toEqual([
      "echo \"prefix=moon-v2-${{ runner.os }}-${{ runner.arch }}-$ImageOS-$ImageVersion-${{ hashFiles('.bun-version', 'bun.lock', '.moon/**/*.yml', '**/moon.yml', '.github/workflows/ci.yml') }}-\" >> \"$GITHUB_OUTPUT\"",
      "bun install --frozen-lockfile",
      gateCommand,
      'bun scripts/check-refs.ts --title "$PR_TITLE"',
      "bun scripts/check-refs.ts --body",
    ]);
    expect(gate.steps.find((s) => s.run === gateCommand)?.if).toBeUndefined();
  });

  test("only pull requests select affected tasks and only successful full runs publish Moon results", () => {
    expect(gate.steps.find(s => s.run === gateCommand)?.env).toEqual({
      BUILD_COMMIT: "${{ github.sha }}",
      OB_GATE_AFFECTED: "${{ github.event_name == 'pull_request' && '1' || '' }}",
      MOON_BASE: "${{ github.event_name == 'pull_request' && format('origin/{0}', github.base_ref) || 'origin/main' }}",
    });
    expect(gate.steps[1]?.uses).toBe("oven-sh/setup-bun@v2");
    const restore = gate.steps.find(s => s.uses === "actions/cache/restore@v6")!;
    expect(restore.if).toBeUndefined();
    expect(restore.with).toEqual({
      path: ".moon/cache/outputs",
      key: "${{ steps.moon.outputs.prefix }}${{ github.sha }}",
      "restore-keys": "${{ steps.moon.outputs.prefix }}",
    });
    const save = gate.steps.at(-1)!;
    expect(save.uses).toBe("actions/cache/save@v6");
    expect(save.if).toBe("success() && github.event_name != 'pull_request' && github.ref == 'refs/heads/main' && steps.restore.outputs.cache-hit != 'true'");
    expect(save.with).toEqual({ path: ".moon/cache/outputs", key: "${{ steps.restore.outputs.cache-primary-key }}" });
  });

  test("the gate shell leaves all targets before the optional affected flag", () => {
    const step = parseGateFile(local)[0]!;
    for (const affected of ["1", ""]) {
      const result = Bun.spawnSync(["bash", "-c", 'bunx() { echo "$MOON_BASE $*"; }\n' + step.run], {
        env: { ...process.env, OB_GATE_AFFECTED: affected, MOON_BASE: affected ? "origin/topic" : "", ...step.env },
      });
      expect(result.stdout.toString().trim()).toBe(
        (affected ? "origin/topic" : "origin/main") + " moon run --concurrency 3 :typecheck :test :test-main :test-skills :test-tools :lint ob-dashboard:build-storybook" +
        (affected ? " --affected" : ""),
      );
    }
  });

  test("the actual PR command selects dashboard typecheck for a committed source edit", () => {
    mkdirSync(join(dir, ".moon"));
    mkdirSync(join(dir, "dashboard/src"), { recursive: true });
    mkdirSync(join(dir, "other"));
    writeFileSync(join(dir, ".gitignore"), ".moon/cache/\nnode_modules/\n");
    symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"), "dir");
    writeFileSync(join(dir, ".moon/workspace.yml"), "projects: {ob-dashboard: dashboard, other: other}\ntelemetry: false\n");
    writeFileSync(join(dir, "dashboard/moon.yml"), [
      "tasks:",
      "  typecheck: {command: 'touch checked'}",
      "  test-main: {command: 'true'}",
      "  test-tools: {command: 'true'}",
      "  test-skills: {command: 'true'}",
      "  test: {command: 'true'}",
      "  lint: {command: 'true'}",
      "  build-storybook: {command: 'true'}",
    ].join("\n"));
    writeFileSync(join(dir, "other/moon.yml"), "tasks:\n  test: {command: 'false'}\n");
    git("add", "-A");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/topic", "HEAD");
    writeFileSync(join(dir, "dashboard/src/page.ts"), "export const x = 1;");
    git("add", "-A");
    git("commit", "-qm", "edit");
    const step = parseGateFile(local)[0]!;
    const result = Bun.spawnSync(["bash", "-c", step.run], {
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: "true", MOON_BASE: "origin/topic", OB_GATE_AFFECTED: "1", ...step.env },
    });
    expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
    expect(existsSync(join(dir, "dashboard/checked"))).toBe(true);
  });

  test("audit reports daily or on manual dispatch on main with read-only access", () => {
    expect(report.on).toEqual({ schedule: [{ cron: "37 5 * * *" }], workflow_dispatch: null });
    expect(report.permissions).toEqual({ contents: "read" });
    expect(audit.if).toBe("github.ref == 'refs/heads/main'");
    expect(audit.steps).toEqual([
      { uses: "actions/checkout@v7" },
      gate.steps[1]!,
      { run: "bun install --frozen-lockfile" },
      { name: "audit", run: auditCommand },
    ]);
  });

  // Exercise the real local runner. Only model command exit codes and failure handling in Actions.
  async function succeeds(job: Job, exits: Record<string, number>) {
    for (const step of job.steps) {
      if (!step.run) continue;
      let code = exits[step.run] ?? 0;
      if (step.run === gateCommand) {
        writeFileSync(join(dir, "gate.json"), local);
        const { result } = await runGate(dir, { ...quiet, force: true, runStep: async (s) => exits[s.run] ?? 0 });
        code = result.ok ? 0 : 1;
      }
      if (code && !step["continue-on-error"]) return job["continue-on-error"] ?? false;
    }
    return true;
  }

  test("a failing audit leaves PR checks green and fails the separate report", async () => {
    const exits = { [auditCommand]: 1 };
    for (const job of Object.values(ci.jobs)) expect(await succeeds(job, exits)).toBe(true);
    expect(await succeeds(audit, exits)).toBe(false);
  });

  test("a failing test still blocks the gate", async () => {
    const tests = parseGateFile(local).find((s) => s.run.split(" ").includes(":test"))!;
    expect(await succeeds(gate, { [tests.run]: 1 })).toBe(false);
  });

  test("`ob gate` runs with no tracker, so CI needs no database", () => {
    expect(planExecution({ command: "gate", args: ["run"], flags: {}, host: "server.test" }).mode).toBe("nodb");
  });
});

describe("runGate", () => {
  test("affected results are separate per base and never satisfy a full run", async () => {
    const before = { ...process.env };
    async function cached(mode: string, base: string) {
      process.env.OB_GATE_AFFECTED = mode;
      process.env.MOON_BASE = base;
      return (await runGate(dir, { ...quiet, runStep: counting().runStep })).cached;
    }
    try {
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      git("commit", "--allow-empty", "-qm", "second");
      expect(await cached("1", "")).toBe(false);
      expect(await cached("1", "origin/main")).toBe(true);
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      expect(await cached("1", "origin/main")).toBe(false);
      git("update-ref", "refs/remotes/origin/topic", "HEAD");
      expect(await cached("1", "origin/topic")).toBe(false);
      expect(await cached("", "origin/topic")).toBe(false);
      expect(await cached("", "origin/main")).toBe(true);
    } finally {
      for (const key of ["OB_GATE_AFFECTED", "MOON_BASE"]) {
        if (before[key] === undefined) delete process.env[key];
        else process.env[key] = before[key];
      }
    }
  });

  test("a second run at the same sha and file hash returns the cached result without running a step", async () => {
    const first = counting();
    const a = await runGate(dir, { ...quiet, runStep: first.runStep });
    expect(a.cached).toBe(false);
    expect(a.result.ok).toBe(true);
    expect(first.ran.map((s) => s.name)).toEqual(["a", "b"]);
    const second = counting();
    const b = await runGate(dir, { ...quiet, runStep: second.runStep });
    expect(b.cached).toBe(true);
    expect(second.ran).toEqual([]);
    expect(b.result).toEqual(a.result);
    expect(gateLine(b)).toContain("cached from");
  });

  test("--force reruns; a new commit or a changed gate.json misses the cache", async () => {
    await runGate(dir, { ...quiet, runStep: counting().runStep });
    const forced = counting();
    expect((await runGate(dir, { ...quiet, force: true, runStep: forced.runStep })).cached).toBe(false);
    expect(forced.ran).toHaveLength(2);
    writeFileSync(join(dir, "gate.json"), JSON.stringify({ steps: [{ name: "a", run: "true" }] }));
    git("commit", "-qam", "one step");
    const changed = counting();
    expect((await runGate(dir, { ...quiet, runStep: changed.runStep })).cached).toBe(false);
    expect(changed.ran.map((s) => s.name)).toEqual(["a"]);
  });

  test("a dirty worktree runs and is never cached", async () => {
    writeFileSync(join(dir, "new.txt"), "x");
    const a = await runGate(dir, { ...quiet, runStep: counting().runStep });
    expect(a.uncached).toContain("uncommitted");
    const again = counting();
    expect((await runGate(dir, { ...quiet, runStep: again.runStep })).cached).toBe(false);
    expect(again.ran).toHaveLength(2);
  });

  test("a red step stops the gate, names the step, and the red result is cached", async () => {
    const red = counting({ a: 3 });
    const r = await runGate(dir, { ...quiet, runStep: red.runStep });
    expect(r.result).toMatchObject({ ok: false, failed: "a" });
    expect(red.ran.map((s) => s.name)).toEqual(["a"]);
    expect(gateLine(r)).toContain("step 'a' exited 3");
    expect((await runGate(dir, { ...quiet, runStep: counting().runStep })).cached).toBe(true);
  });

  test("the live runner runs the step with its env in the repo root", async () => {
    writeFileSync(join(dir, "gate.json"), JSON.stringify({ steps: [{ name: "env", run: 'test "$X" = 1 && test -f gate.json', env: { X: "1" } }] }));
    git("commit", "-qam", "env");
    expect((await runGate(join(dir), quiet)).result.ok).toBe(true);
  });

  test("steps run without the caller's OMNISLASH_* pointers, as in CI", async () => {
    expect(gateEnv({ PATH: "/bin", OMNISLASH_API_URL_FILE: "x", OMNISLASH_STORE: "sqlite" })).toEqual({ PATH: "/bin" });
    writeFileSync(join(dir, "gate.json"), JSON.stringify({ steps: [{ name: "clean", run: 'test -z "$OMNISLASH_API_URL_FILE"' }] }));
    git("commit", "-qam", "clean");
    // Restored, not deleted: preload points it at a missing file, and with it gone every later test in this
    // process would read the developer's real ~/.omnislash_api_url and turn into an API client.
    const prev = process.env.OMNISLASH_API_URL_FILE;
    process.env.OMNISLASH_API_URL_FILE = "/nowhere";
    try {
      expect((await runGate(dir, quiet)).result.ok).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.OMNISLASH_API_URL_FILE;
      else process.env.OMNISLASH_API_URL_FILE = prev;
    }
  });

  test("a repo with no gate.json is refused by name", async () => {
    git("rm", "-q", "gate.json");
    git("commit", "-qm", "no gate");
    await expect(runGate(dir, quiet)).rejects.toThrow("no gate.json");
  });
});
