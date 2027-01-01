import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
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
  const f = { dir, change: {}, serve: false, count: undefined as number | undefined, crash: false, origin: "https://api.test:5050", resolve: "api.test:5050:127.0.0.1",
    ids: [] as string[], run, runs: [run], tip: sha, tips: [] as string[], posts: [] as string[],
    requests: [] as string[], response: { code: 0, out: '{"kicked":true}\n200' },
    now: 10000000, status: 200,
    tick(argv: string[] = []) {
      return tick({ dir, served: dir + "/served", token: dir + "/token", origin: f.origin,
        resolve: f.resolve, now: f.now }, (args, input) => {
        expect(args.join(" ")).not.toContain("private-canary");
        if (args.includes("ls-remote")) return { code: 0, out: (f.tips.shift() ?? f.tip) + "\trefs/heads/main\n" };
        const url = args.at(-1)!;
        expect(args[1]).toBe("-q");
        expect(args).not.toContain("-L");
        expect(args).not.toContain("--location");
        if (url === "https://api.test:5050/api/ob/deploys/run") {
          expect(args).toContain("api.test:5050:127.0.0.1");
          const intent = JSON.parse(readFileSync(dir + "/" + f.tip, "utf8"));
          expect(intent.requestId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
          expect(input).toBe("Authorization: Bearer private-canary\nX-Omnislash-Deploy-Request: " + intent.requestId + "\n");
          f.ids.push(intent.requestId);
          f.posts.push(JSON.parse(args[args.indexOf("--data") + 1]!).sha);
          expect(JSON.parse(readFileSync(dir + "/" + f.tip, "utf8"))).toMatchObject({
            version: 1, sha: f.tip, state: "intent", time: new Date(f.now).toISOString(),
            ...(argv.length ? { source: "manual", runId: null, attempt: null }
              : { source: "push", runId: f.runs.at(-1)!.id, attempt: f.run.run_attempt }),
          });
          if (f.crash) throw Error("interrupted");
          return f.response;
        }
        expect(input).toBeUndefined();
        expect(url).toStartWith("https://api.github.com/repos/slashsuite/omnislash/actions/");
        f.requests.push(url);
        expect(url).toContain("/workflows/422445647/runs?branch=main&event=push&head_sha=" + f.tip);
        if (f.requests.length === 2) {
          Object.assign(f.run, f.change);
          if (f.serve) writeFileSync(dir + "/served", sha);
        }
        const body = { total_count: f.count ?? f.runs.length, workflow_runs: f.runs };
        return { code: 0, out: JSON.stringify(body) + "\n" + f.status };
      }, argv);
    },
    later() { f.now += 610000; return f.tick(); },
    [Symbol.dispose]() { rmSync(dir, { recursive: true }); },
  };
  return f;
}

test("current successful main once across restarts and rollback", () => {
  using f = fixture();
  expect(f.tick(["--dry-run"])).toContain("would deploy");
  expect(f.posts).toEqual([]);
  expect(readdirSync(f.dir).sort()).toEqual(["served", "token"]);
  f.tick();
  writeFileSync(f.dir + "/served", sha);
  f.tick();
  writeFileSync(f.dir + "/served", other);
  f.run.run_attempt++;
  f.later();
  f.run.id++;
  f.later();
  expect(f.posts).toEqual([sha]);
  expect(f.requests[0]).toContain("head_sha=" + sha);
  expect(f.requests).toHaveLength(4);
});

test("served tip costs no REST calls and superseded main cannot deploy", () => {
  using f = fixture();
  f.tip = other;
  f.tick();
  expect(f.requests).toHaveLength(0);
  f.tip = sha;
  f.tips = [sha, other];
  f.tick();
  f.now += 60000;
  expect(f.tick()).toBe("waiting");
  expect(f.requests).toHaveLength(2);
  expect(f.posts).toEqual([]);
});

for (const patch of [
  { head_repository: { full_name: "fork/omnislash" } }, { repository: null },
  { head_branch: "topic" }, { head_sha: other }, { event: "pull_request" },
  { event: "schedule" }, { event: "workflow_dispatch" }, { workflow_id: 1 },
  { path: "other.yml" }, { run_number: 0 }, { id: "bad" }, { run_attempt: 0 },
]) test("reject run " + JSON.stringify(patch), () => {
  using f = fixture();
  Object.assign(f.run, patch);
  f.tick();
  expect(f.posts).toEqual([]);
});

for (const [status, conclusion] of [["queued", ""], ["in_progress", ""], ["completed", "failure"],
  ["completed", "cancelled"], ["completed", "success"]] as const) {
  test("dispatch newest push regardless of " + status + conclusion, () => {
    using f = fixture();
    f.runs.push({ ...f.run, run_number: 5, id: 13, status, conclusion });
    f.tick();
    expect(f.requests).toHaveLength(2);
    expect(f.posts).toEqual([sha]);
  });
}

for (const change of [{ id: 13 }, { run_attempt: 2 }, { run_number: 5 }]) {
  test("recheck push " + JSON.stringify(change), () => {
    using f = fixture();
    f.change = change;
    expect(f.tick()).toContain("CI changed");
    expect(f.posts).toEqual([]);
  });
}

test("incomplete list and duplicate run numbers fail closed", () => {
  using f = fixture();
  f.count = 2;
  f.tick();
  f.runs.push({ ...f.run, id: 13 });
  f.later();
  expect(f.posts).toEqual([]);
});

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
  expect(f.posts).toEqual([]);
});

for (const response of [
  { code: 6, out: "" },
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
  test("ambiguous result blocks every attempt " + response.out.slice(-3), () => {
    using f = fixture();
    f.response = response;
    expect(f.tick()).not.toContain("private-canary");
    expect(f.later()).toContain("reserved");
    expect(f.posts).toHaveLength(1);
    f.run.run_attempt++;
    f.later();
    expect(f.posts).toHaveLength(1);
  });
}

test("new main bypasses prior cooldown, returning main retains deduplication", () => {
  using f = fixture();
  f.tick();
  for (const revision of ["c".repeat(40), sha]) {
    f.tip = f.run.head_sha = revision;
    f.tick();
  }
  expect(f.posts).toEqual([sha, "c".repeat(40)]);
});

test("interruption with persisted intent never repeats the POST", () => {
  using f = fixture();
  f.crash = true;
  expect(() => f.tick()).toThrow("interrupted");
  expect(f.tick()).toContain("reserved");
  expect(f.posts).toHaveLength(1);
});

test("GitHub aliases never receive a deployment header", () => {
  using f = fixture();
  f.origin = "https://api.github.com.";
  f.resolve = "";
  expect(() => f.tick()).toThrow("invalid local origin");
  expect(f.requests).toHaveLength(1);
});

const manual = ["--manual-sha", sha];
for (const args of [manual, []]) {
  test("shared reservation and fresh served check " + args.length, () => {
    using f = fixture();
    f.tick(args);
    expect(f.requests).toHaveLength(args.length ? 0 : 2);
    expect(JSON.parse(readFileSync(f.dir + "/" + sha, "utf8"))).toMatchObject({ state: "accepted", requestId: f.ids[0] });
    f.tick(args.length ? [] : manual);
    expect(f.posts).toEqual([sha]);
  });

  test("refuse legacy and malformed records " + args.length, () => {
    for (const suffix of ["-99-8", "-11-1", "", ".tmp", "-bad"]) {
      using f = fixture();
      const path = f.dir + "/" + sha + suffix;
      const value = suffix === "-99-8" ? "intent" : suffix === "-11-1" ? "accepted" : "";
      writeFileSync(path, value);
      f.tick(args);
      expect(f.posts).toEqual([]);
      expect(readFileSync(path, "utf8")).toBe(value);
    }
    using f = fixture();
    mkdirSync(f.dir + "/" + sha);
    f.tick(args);
    expect(f.posts).toEqual([]);
  });

  test("served revision never starts even with missing or stale smoke " + args.length, () => {
    using f = fixture();
    writeFileSync(f.dir + "/served", sha);
    f.tick(args);
    writeFileSync(f.dir + "/smoke", "stale");
    f.tick(args);
    writeFileSync(f.dir + "/" + sha, "intent");
    f.tick(args);
    expect(f.posts).toEqual([]);
    expect(f.requests).toEqual([]);
  });
}

test("served marker moves during confirmation", () => {
  using f = fixture();
  f.serve = true;
  f.tick();
  expect(f.posts).toEqual([]);
});

test("manual pin must match main twice and survive strict parsing", () => {
  using f = fixture();
  for (const args of [["--manual-sha"], [...manual, "extra"], [...manual, "--dry-run"],
    ["--dry-run", ...manual], ["--manual-sha", sha.toUpperCase()], ["--manual-sha", "a"],
    ["--manual-sha", "g".repeat(40)], ["--manual-sha=" + sha], ["--unknown"]]) {
    expect(() => f.tick(args)).toThrow("invalid arguments");
  }
  f.tips = [other, sha, other];
  f.tick(manual);
  f.tick(manual);
  expect(f.requests).toEqual([]);
  expect(f.posts).toEqual([]);
  expect(readdirSync(f.dir).sort()).toEqual(["served", "token"]);
});

test("manual retry only after definite nonacceptance", () => {
  using f = fixture();
  f.response = { code: 7, out: "" };
  f.tick(manual);
  f.response = { code: 28, out: "" };
  f.tick(manual);
  f.tick(manual);
  f.tick();
  expect(f.posts).toEqual([sha, sha]);
  expect(f.requests).toEqual([]);
});

test("installed fallback uses service flock and parser arguments", () => {
  using f = fixture();
  const deploy = new URL("../../../ops/deploy/", import.meta.url);
  const service = readFileSync(new URL("omnislash-ci-deploy.service", deploy), "utf8");
  const command = service.split("ExecStart=")[1]!.trim();
  const readme = readFileSync(new URL("README.md", deploy), "utf8");
  expect(readme).toContain(command + ' --manual-sha "$SHA"');
  const [flock, flag, lock] = command.split(" ");
  expect([flock, flag, lock]).toEqual(["/usr/bin/flock", "-n", "/var/lib/omnislash-ci-deploy/lock"]);
  const local = f.dir + "/lock";
  const result = Bun.spawnSync([flock!, local, flock!, flag!, local, "touch", f.dir + "/started"]);
  expect(result.exitCode).toBe(1);
  expect(readdirSync(f.dir)).not.toContain("started");
  f.tick(manual);
  expect(f.posts).toEqual([sha]);
});

test("malformed marker and cooldown fail closed", () => {
  for (const name of ["served", "poll"]) {
    using f = fixture();
    writeFileSync(f.dir + "/" + name, "{}");
    expect(() => f.tick()).toThrow();
    expect(() => f.tick(manual)).toThrow();
    expect(f.posts).toEqual([]);
  }
});

test("same pin after definite busy gets a fresh identity, lost reply retains intent", () => {
  using f = fixture();
  f.response.out = JSON.stringify({ error: { message: "a live deploy is already running; run this again after it finishes (ob deploy status)" } }) + "\n409";
  f.tick();
  f.response.code = 28;
  f.later();
  expect(new Set(f.ids).size).toBe(2);
  expect(JSON.parse(readFileSync(f.dir + "/" + sha, "utf8"))).toMatchObject({ requestId: f.ids[1], state: "intent" });
  f.later();
  expect(f.posts).toHaveLength(2);
});
