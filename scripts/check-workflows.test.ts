import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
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
    jobs: { tla: { steps: Step[] }; "deploy-smoke": { steps: [{ run: string }] } };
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

describe("main push deployment reporting", () => {
  test("only an opted-in main push can read statuses independently", async () => {
    const ci = await readCI();
    const job = ci.jobs["deploy-smoke"];
    const script = job.steps[0].run;
    function check(actual: unknown) {
      expect(actual).toEqual({
        if: "github.repository == 'slashsuite/omnislash' && github.event_name == 'push' && github.ref == 'refs/heads/main' && vars.OMNISLASH_DEPLOY_REPORTING == 'true'",
        "runs-on": "ubuntu-latest",
        "timeout-minutes": 28,
        permissions: { statuses: "read" },
        steps: [{
          name: "Check deployment and Jasper smoke",
          shell: "node {0}",
          env: { TOKEN: "${{ github.token }}", BOT_ID: "${{ vars.OMNISLASH_DEPLOY_BOT_ID }}" },
          run: script,
        }],
      });
    }
    check(job);
    const checkScript = (source: string) => expect(source).not.toMatch(/\$\{\{|\brequire\b|\bimport\b|child_process|dispatches/);
    checkScript(script);
    expect(() => checkScript(script + "require('child_process')")).toThrow();
    expect(() => check({ ...job, if: "github.event_name == 'push'" })).toThrow();
    expect(() => check({ ...job, permissions: { statuses: "write" } })).toThrow();
    expect(() => check({ ...job, needs: "gate" })).toThrow();
  });

  const sha = "a".repeat(40);
  const repo = "https://api.github.com/repos/slashsuite/omnislash";
  const example = {
    url: "https://api.github.com/repos/octocat/Hello-World/statuses/6dcb09b5b57875f334f61aebed695e2e4193db5e",
    id: 1, creator: { id: 1, type: "User" }, context: "continuous-integration/jenkins",
    state: "success", description: "Build has completed successfully", target_url: "https://ci.example.com/1000/output",
  };
  const pass = {
    ...example, url: `${repo}/statuses/${sha}`, creator: { id: 42, type: "Bot", login: "publisher" },
    context: "omnislash/deploy/123/2", description: "verified",
  };
  const pending = { ...pass, state: "pending" };
  const older = { ...pass, id: 999 };
  const page = (n: number) => Array.from({ length: 100 }, (_, i) => ({ ...example, id: 100 * n + i }));
  type Reply = { body?: unknown; status?: number; headers?: Record<string, string>; elapsed?: number; timeout?: boolean };

  async function run(replies: Reply[], result: string, bot = "42") {
    const script = (await readCI()).jobs["deploy-smoke"].steps[0].run;
    const pages: number[] = [];
    const logs: string[] = [];
    const requests: { url: string; options: RequestInit; start: number }[] = [];
    let now = 0;
    const proc = {
      env: { GITHUB_SHA: sha, GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2", TOKEN: "secret", BOT_ID: bot },
      exitCode: 0,
    };
    await runInNewContext(script, {
      process: proc, console: { log: (line: string) => logs.push(line) },
      Date: { now: () => now, parse: Date.parse },
      AbortSignal: { timeout: (ms: number) => ({ ms, throwIfAborted() {} }) },
      setTimeout(resolve: () => void, ms: number) { now += ms; resolve(); },
      async fetch(url: string, options: RequestInit) {
        const reply = replies[pages.length] ?? replies.at(-1);
        pages.push(Number(new URL(url).searchParams.get("page")));
        requests.push({ url, options, start: now });
        if (!reply || pages.length > 100) throw new Error("unexpected request");
        now += reply.elapsed ?? 0;
        if (reply.timeout) throw new DOMException("secret", "TimeoutError");
        return { status: reply.status ?? 200, headers: new Headers(reply.headers), json: () => reply.body };
      },
    });
    for (const [index, { url, options, start }] of requests.entries()) {
      expect(url).toBe(`${repo}/commits/${sha}/statuses?per_page=100&page=${pages[index]}`);
      expect(options).toEqual({
        headers: { Authorization: "Bearer secret", Accept: "application/vnd.github+json" },
        redirect: "manual", signal: expect.objectContaining({ ms: Math.min(15000, 1500000 - start) }),
      });
    }
    expect(logs).toEqual([`SHA ${sha} run 123 attempt 2 result ${result}`]);
    expect(proc.exitCode).toBe(result === "verified" ? 0 : 1);
    return { pages, now };
  }

  test("first exact context wins across pages regardless of numeric order", async () => {
    const spoof = { ...pass, creator: { ...pass.creator, id: 43 } };
    await run([{ body: [pass, { ...spoof, id: 2 }] }], "verified");
    await run([{ body: [spoof, older] }], "invalid-evidence");
    const ok = await run([{ body: page(1) }, { body: [pending, older] }, { body: [pass] }], "verified");
    expect(ok).toEqual({ pages: [1, 2, 1], now: 15000 });
    await run([{ body: page(1) }, { body: [{ ...pass, state: "error", description: "superseded" }, older] }], "superseded");
    const missing = await run([{ body: [example, { ...pass, id: 2, context: "omnislash/deploy/123/1" },
      { ...pass, id: 3, context: "omnislash/deploy/124/2" }] }], "unresolved");
    expect(missing.pages).toHaveLength(100);
  });

  test("reject malformed, ambiguous or untrusted proof without falling back", async () => {
    for (const bot of ["", "0", "42x", "9007199254740992"]) {
      expect((await run([], "invalid-bot", bot)).pages).toEqual([]);
    }
    for (const patch of [
      { creator: undefined }, { creator: { id: 42, type: "User" } }, { creator: { type: "Bot", id: "42" } },
      { url: pass.url.replace(sha, "b".repeat(40)), target_url: pass.url },
      { id: -1 }, { id: 1.5 }, { id: Number.MAX_SAFE_INTEGER + 1 }, { id: older.id },
      { description: "secret" }, { state: "failure" }, { state: "success", description: "recovery-verified" },
    ]) await run([{ body: [{ ...pass, ...patch }, older] }], "invalid-evidence");
    for (const body of [null, {}, [null, pass], [...page(1), pass]]) await run([{ body }], "invalid-evidence");
    await run([{ body: [pass], headers: { link: '<https://example.com/>; rel="next"' } }], "invalid-evidence");
    await run([{ body: [pass], headers: { link: "<https://example.com/>; rel=next" } }], "invalid-evidence");
    expect((await run(Array.from({ length: 10 }, (_, i) => ({ body: page(i + 1) })), "invalid-evidence")).pages).toHaveLength(10);
  });

  test("preserve terminal failure labels including verified recovery", async () => {
    for (const [state, labels] of [
      ["failure", ["deploy-failed", "smoke-failed", "recovery-verified", "recovery-failed"]],
      ["error", ["stale-pin", "superseded", "unresolved"]],
    ] as const) {
      for (const description of labels) await run([{ body: [{ ...pass, state, description }, older] }], description);
    }
  });

  test("restart transient polls at page one within the request and wall clock budgets", async () => {
    const success = { body: [pass] };
    const exhausted = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1600" };
    for (const body of [[pending], page(1)]) {
      expect((await run([{ body, headers: exhausted }, success], "unresolved")).pages).toEqual([1]);
    }
    const reset = { ...exhausted, "x-ratelimit-reset": "45" };
    expect(await run([{ body: page(1), headers: reset }, success], "verified")).toEqual({ pages: [1, 2], now: 45000 });
    const limited = { status: 403, headers: { "retry-after": "30", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "45" } };
    expect(await run([{ body: page(1) }, limited, success], "verified")).toEqual({ pages: [1, 2, 1], now: 45000 });
    expect(await run([{ timeout: true, elapsed: 15000 }, success], "verified")).toEqual({ pages: [1, 1], now: 30000 });
    for (const reply of [limited, { status: 429 }, { status: 503 }, { timeout: true }]) {
      expect((await run([reply], "unresolved")).pages).toHaveLength(3);
    }
    for (const status of [302, 403, 404]) await run([{ status }, success], "request-failed");
    await run([{ status: 429, headers: { "retry-after": "1501" } }, success], "unresolved");
    await run([{ ...success, elapsed: 1500000 }], "unresolved");
  });
});
