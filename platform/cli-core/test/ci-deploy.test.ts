import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { tick } from "../../../ops/deploy/ci-deploy.ts";

const sha = "a".repeat(40);
const other = "b".repeat(40);
const repo = { full_name: "slashsuite/omnislash" };
const success = { status: "completed", conclusion: "success" };
function fixture() {
  const dir = mkdtempSync(tmpdir() + "/ci-deploy-");
  writeFileSync(dir + "/token", "private-canary");
  writeFileSync(dir + "/served", other);
  const run = { ...success, id: 12, run_attempt: 1, run_number: 4, head_sha: sha,
    workflow_id: 422445647, path: ".github/workflows/ci.yml", event: "push",
    head_branch: "main", repository: repo, head_repository: repo };
  const jobs = ["gate", "tla"].map(name => ({ ...success, name, run_id: 12, head_sha: sha, run_attempt: 1 }));
  const f = { rerun: false, crash: false, origin: "https://api.test:5050", resolve: "api.test:5050:127.0.0.1",
    run, jobs, runs: [run], tip: sha, tips: [] as string[], posts: [] as string[],
    requests: [] as string[], response: { code: 0, out: '{"kicked":true}\n200' },
    now: 10000000, status: 200,
    tick(dry = false) {
      return tick({ dir, served: dir + "/served", token: dir + "/token", origin: f.origin,
        resolve: f.resolve, dry, now: f.now }, (args, input) => {
        expect(args.join(" ")).not.toContain("private-canary");
        if (args.includes("ls-remote")) return { code: 0, out: (f.tips.shift() ?? f.tip) + "\trefs/heads/main\n" };
        const url = args.at(-1)!;
        expect(args[1]).toBe("-q");
        expect(args).not.toContain("-L");
        expect(args).not.toContain("--location");
        if (url === "https://api.test:5050/api/ob/deploys/run") {
          expect(args).toContain("api.test:5050:127.0.0.1");
          expect(input).toBe("Authorization: Bearer private-canary\n");
          f.posts.push(JSON.parse(args[args.indexOf("--data") + 1]!).sha);
          if (f.crash) throw Error("interrupted");
          return f.response;
        }
        expect(input).toBeUndefined();
        expect(url).toStartWith("https://api.github.com/repos/slashsuite/omnislash/actions/");
        f.requests.push(url);
        if (f.rerun && url.includes("/jobs")) f.run.run_attempt++;
        const body = url.includes("/jobs") ? { total_count: 2, jobs } : { total_count: f.runs.length, workflow_runs: f.runs };
        return { code: 0, out: JSON.stringify(body) + "\n" + f.status };
      });
    },
    later() { f.now += 610000; return f.tick(); },
    [Symbol.dispose]() { rmSync(dir, { recursive: true }); },
  };
  return f;
}

test("current successful main once across restarts and rollback", () => {
  using f = fixture();
  expect(f.tick(true)).toContain("would deploy");
  expect(f.posts).toEqual([]);
  f.tick();
  f.tick();
  f.later();
  expect(f.posts).toEqual([sha]);
  expect(f.requests[0]).toContain("head_sha=" + sha);
  expect(f.requests[1]).toContain("/runs/12/attempts/1/jobs");
});

test("served tip costs no REST calls and superseded main cannot deploy", () => {
  using f = fixture();
  f.tip = other;
  f.tick();
  expect(f.requests).toHaveLength(0);
  f.tips = [sha, other];
  f.tick();
  expect(f.posts).toEqual([]);
});

for (const patch of [
  { head_repository: { full_name: "fork/omnislash" } }, { repository: null },
  { head_branch: "topic" }, { head_sha: other }, { event: "pull_request" },
  { event: "schedule" }, { event: "workflow_dispatch" }, { workflow_id: 1 },
  { path: "other.yml" }, { conclusion: "failure" }, { id: "bad" }, { run_attempt: 0 },
]) test("reject run " + JSON.stringify(patch), () => {
  using f = fixture();
  Object.assign(f.run, patch);
  f.tick();
  expect(f.posts).toEqual([]);
});

test("newest pending push blocks older success and polls after two minutes", () => {
  using f = fixture();
  for (const job of f.jobs) job.run_id = 13;
  f.runs.push({ ...f.run, run_number: 5, id: 13, status: "queued" });
  f.tick();
  f.now += 60000;
  f.tick();
  expect(f.requests).toHaveLength(1);
  f.now += 60000;
  f.tick();
  expect(f.requests).toHaveLength(2);
  expect(f.requests.every(url => !url.includes("/jobs"))).toBe(true);
  expect(f.posts).toEqual([]);
});

for (const index of [0, 1]) {
  for (const patch of [{ conclusion: "skipped" }, { conclusion: "failure" }, { status: "queued" },
    { name: "" }, { head_sha: other }, { run_attempt: 2 }, { run_id: 0 }]) {
    test("require job " + index + JSON.stringify(patch), () => {
      using f = fixture();
      Object.assign(f.jobs[index]!, patch);
      f.tick();
      expect(f.posts).toEqual([]);
    });
  }
}

test("missing evidence, rate limits and transient REST failures defer polling", () => {
  using f = fixture();
  f.status = 429;
  f.tick();
  f.later();
  expect(f.requests).toHaveLength(1);
  f.now += 3600000 - 610000;
  f.status = 502;
  expect(f.tick()).toContain("GitHub unavailable");
  expect(f.requests).toHaveLength(2);
  f.status = 200;
  f.runs = [];
  f.now += 119999;
  expect(f.tick()).toBe("waiting");
  expect(f.requests).toHaveLength(2);
  f.now++;
  expect(f.tick()).toContain("awaiting CI");
  expect(f.requests).toHaveLength(3);
  f.now += 120000;
  f.runs = [f.run];
  f.jobs.pop();
  expect(f.tick()).toContain("required jobs unproven");
  expect(f.requests).toHaveLength(5);
  expect(f.posts).toEqual([]);
});

for (const response of [
  { code: 7, out: "" },
  { code: 0, out: '{"error":{"message":"a live deploy is already running; run this again after it finishes (ob deploy status)"}}\n409' },
]) test("definite nonacceptance retries " + response.code, () => {
  using f = fixture();
  f.response = response;
  f.tick();
  f.now += 60000;
  f.tick();
  expect(f.posts).toHaveLength(2);
});

for (const response of [{ code: 28, out: "private-canary" }, { code: 0, out: "{}\n409" }, { code: 0, out: "{}\n302" }]) {
  test("ambiguous result requires new green attempt " + response.out.slice(-3), () => {
    using f = fixture();
    f.response = response;
    expect(f.tick()).not.toContain("private-canary");
    expect(f.later()).toContain("ambiguous");
    expect(f.posts).toHaveLength(1);
    f.run.run_attempt++;
    for (const job of f.jobs) job.run_attempt++;
    f.later();
    expect(f.posts).toHaveLength(2);
  });
}

test("new main bypasses prior cooldown, returning main retains deduplication", () => {
  using f = fixture();
  f.tick();
  for (const revision of ["c".repeat(40), sha]) {
    f.tip = f.run.head_sha = revision;
    for (const job of f.jobs) job.head_sha = revision;
    f.tick();
  }
  expect(f.posts).toEqual([sha, "c".repeat(40)]);
});

test("interruption with persisted intent never repeats the POST", () => {
  using f = fixture();
  f.crash = true;
  expect(() => f.tick()).toThrow("interrupted");
  expect(f.tick()).toContain("ambiguous intent");
  expect(f.posts).toHaveLength(1);
});

test("GitHub aliases never receive a deployment header", () => {
  using f = fixture();
  f.origin = "https://api.github.com.";
  f.resolve = "";
  expect(() => f.tick()).toThrow("invalid local origin");
  expect(f.requests).toHaveLength(2);
});

test("a newer successful attempt during job lookup invalidates the old evidence", () => {
  using f = fixture();
  f.rerun = true;
  expect(f.tick()).toContain("CI changed");
  expect(f.posts).toEqual([]);
});
