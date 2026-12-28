import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkWorkflow } from "./check-workflows.ts";

describe("checkWorkflow", () => {
  test("ubuntu-latest passes", () => {
    const text = `jobs:\n  gate:\n    runs-on: ubuntu-latest\n    steps: []\n`;
    expect(checkWorkflow("ci.yml", text)).toEqual([]);
  });

  test("self-hosted fails", () => {
    const text = `jobs:\n  gate:\n    runs-on: self-hosted\n`;
    expect(checkWorkflow("ci.yml", text)).toHaveLength(1);
  });

  test("a label list containing self-hosted fails", () => {
    const text = `jobs:\n  gate:\n    runs-on: [self-hosted, linux]\n`;
    expect(checkWorkflow("ci.yml", text)).toHaveLength(1);
  });

  test("an expression fails", () => {
    const text = `jobs:\n  gate:\n    runs-on: ubuntu-\${{ matrix.os }}\n`;
    expect(checkWorkflow("ci.yml", text)).toHaveLength(1);
  });

  test("a uses job whose with.runs-on is not hosted fails", () => {
    const text = `jobs:\n  call:\n    uses: ./.github/workflows/other.yml\n    with:\n      runs-on: proxmox\n`;
    expect(checkWorkflow("ci.yml", text)).toHaveLength(1);
  });

  test("a uses job with no runs-on passes", () => {
    const text = `jobs:\n  call:\n    uses: ./.github/workflows/other.yml\n`;
    expect(checkWorkflow("ci.yml", text)).toEqual([]);
  });
});

async function readCI() {
  const text = await Bun.file(new URL("../.github/workflows/ci.yml", import.meta.url)).text();
  type Step = { id?: string; uses?: string; run?: string; if?: string };
  return Bun.YAML.parse(text) as {
    on: Record<string, unknown>;
    jobs: { tla: { steps: Step[] } };
  };
}

test("only Java and TLC depend on the pull request path check", async () => {
  const ci = await readCI();
  for (const trigger of Object.values(ci.on)) {
    if (!trigger) continue;
    expect(trigger).not.toHaveProperty("paths");
    expect(trigger).not.toHaveProperty("paths-ignore");
  }

  const { steps } = ci.jobs.tla;
  expect(steps[0]).toMatchObject({ uses: "actions/checkout@v7", with: { "fetch-depth": 0 } });
  for (const step of steps) {
    expect(step.uses ?? "").not.toContain("setup-bun");
    expect(step.run ?? "").not.toMatch(/\$\{\{\s*github\.event/);
  }
  expect(steps[1]).toMatchObject({
    id: "changes",
    env: {
      EVENT_NAME: "${{ github.event_name }}",
      BASE_SHA: "${{ github.event.pull_request.base.sha }}",
      HEAD_SHA: "${{ github.event.pull_request.head.sha }}",
    },
  });
  const guard = "steps.changes.outputs.run == 'true'";
  expect(steps.find((step) => step.uses === "actions/setup-java@v6")?.if).toBe(guard);
  expect(steps.find((step) => step.run === "bash platform/state-machine/model/tlc.sh")?.if).toBe(guard);
});

test("the TLC filter runs for either watched path and fails on an invalid diff", async () => {
  const { steps } = (await readCI()).jobs.tla;
  const script = steps.find((step) => step.id === "changes")?.run;
  if (!script) throw new Error("Missing TLC changes script");

  const cwd = mkdtempSync(join(tmpdir(), "tla-filter-"));
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" };
  function git(...args: string[]) {
    return execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  }
  const run = (event: string, base = "", head = "") => {
    const output = join(cwd, "output");
    writeFileSync(output, "");
    execFileSync("bash", ["-e", "-c", script], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
      env: { ...env, EVENT_NAME: event, BASE_SHA: base, HEAD_SHA: head, GITHUB_OUTPUT: output },
    });
    return readFileSync(output, "utf8").trim();
  };

  try {
    git("init", "-q");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    git("commit", "--allow-empty", "-qm", "base");
    for (const [path, expected] of [
      ["platform/state-machine/model/example.tla", "run=true"],
      [".github/workflows/ci.yml", "run=true"],
      ["README.md", "run=false"],
    ] as const) {
      const base = git("rev-parse", "HEAD");
      mkdirSync(join(cwd, dirname(path)), { recursive: true });
      writeFileSync(join(cwd, path), "change");
      git("add", path);
      git("commit", "-qm", path);
      expect(run("pull_request", base, git("rev-parse", "HEAD"))).toBe(expected);
    }
    for (const event of ["push", "schedule", "workflow_dispatch"]) {
      expect(run(event)).toBe("run=true");
    }
    expect(() => run("pull_request", "missing", "HEAD")).toThrow();
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
