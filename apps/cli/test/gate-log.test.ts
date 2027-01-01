// The gate keeps each step's whole output in a log, names the failed step's log, and no log problem or background
// child changes the verdict or holds the gate open.
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { appendFileSync, symlinkSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gateLine, runGate } from "../src/commands/gate.ts";
import { pruneRunLogs } from "../src/gate-log.ts";
import { watchPgStalls } from "../src/pg-stall-log.ts";
import { defaultReviewReaders } from "../src/review-readers.ts";
import { reviewRun, type ReviewRunDeps } from "../src/review-run.ts";

const CLI = join(import.meta.dir, "../src/index.ts");

let dir: string;
let out: string;
const git = (...args: string[]) => {
  const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
};
/** Commit a gate.json with these steps, each `[name, run]`. */
const steps = (...list: [string, string][]) => {
  writeFileSync(join(dir, "gate.json"), JSON.stringify({ steps: list.map(([name, run]) => ({ name, run, env: { OUT: out } })) }));
  git("add", "-A");
  git("commit", "-qm", "gate");
};
const quiet = { log: () => {} };
const logs = () => join(dir, ".git", "ob-gate", "logs");

/** `ob gate run` in its own process, stdout and stderr in files so a background child cannot hold the read open. */
async function cli(...args: string[]) {
  const [o, e] = [join(out, "stdout"), join(out, "stderr")];
  const proc = Bun.spawn(["bun", CLI, "gate", "run", ...args], { cwd: dir, stdin: "ignore", stdout: Bun.file(o), stderr: Bun.file(e) });
  const code = await proc.exited;
  return { code, stdout: readFileSync(o, "utf8"), stderr: readFileSync(e, "utf8") };
}

async function until(what: string, done: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (done()) return;
    await Bun.sleep(20);
  }
  throw new Error(`never happened: ${what}`);
}

beforeEach(() => {
  const tmp = process.env.TMPDIR || tmpdir();
  dir = mkdtempSync(join(tmp, "ob-gate-log-"));
  out = mkdtempSync(join(tmp, "ob-gate-log-out-"));
  git("init", "-q");
});
afterEach(() => {
  for (const d of [dir, out]) rmSync(d, { recursive: true, force: true });
});

describe("a step's log", () => {
  test("a red step's whole output is in its log and on stderr in order, and the red line names the log, fresh and cached", async () => {
    steps(["ok", "echo fine"], ["unit tests/a", "echo first; seq 1 300000; echo mid >&2; seq 1 10; echo last >&2; exit 3"]);
    const red = await cli();
    expect(red.code).toBe(1);
    const path = red.stdout.trim().split("; log: ")[1]!;
    expect(basename(path)).toBe("2-unit-tests-a.log");
    const seq = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}\n`).join("");
    const whole = `first\n${seq(300000)}mid\n${seq(10)}last\n`;
    expect(whole.length).toBeGreaterThan(1024 * 1024);
    expect(readFileSync(path, "utf8") === whole).toBe(true);
    expect(red.stderr.endsWith(whole)).toBe(true);
    expect(red.stderr).toStartWith("gate: ok: echo fine\nfine\ngate: unit tests/a: ");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    expect(statSync(logs()).mode & 0o777).toBe(0o700);
    expect(readdirSync(dirname(path)).sort()).toEqual(["1-ok.log", "2-unit-tests-a.log"]);

    const cached = await runGate(dir, quiet);
    expect(cached.cached).toBe(true);
    expect(gateLine(cached)).toEndWith(`(--force reruns); log: ${path}`);
    rmSync(path);
    expect(gateLine(await runGate(dir, quiet))).toEndWith("(--force reruns)");
  });

  test("output is on stderr while the step still runs", async () => {
    steps(["live", 'echo early; until test -e "$OUT/go"; do sleep 0.02; done']);
    const run = cli();
    await until("early output", () => existsSync(join(out, "stderr")) && readFileSync(join(out, "stderr"), "utf8").includes("\nearly\n"));
    writeFileSync(join(out, "go"), "");
    expect((await run).code).toBe(0);
  });

  test("--json stdout is one document with the log paths; a dirty run is logged too; a green line names no log", async () => {
    steps(["a", "echo out; echo err >&2"]);
    writeFileSync(join(dir, "new.txt"), "x");
    const json = JSON.parse((await cli("--json")).stdout);
    expect(json).toMatchObject({ v: 1, ok: true, cached: false, uncached: expect.stringContaining("uncommitted") });
    expect(json.steps[0].log).toBe(join(json.log_dir, "1-a.log"));
    expect(readFileSync(json.steps[0].log, "utf8")).toBe("out\nerr\n");
    expect(gateLine(await runGate(dir, quiet))).not.toContain("log:");
  });

  test("a step that writes to /dev/stderr by name does not wipe what came before", async () => {
    steps(["a", "echo before; echo named > /dev/stderr; echo after; exit 1"]);
    const { result } = await runGate(dir, quiet);
    expect(readFileSync(result.steps[0]!.log!, "utf8")).toBe("before\nnamed\nafter\n");
  });

  test("`ob review run` on a red gate names the failed step's log", async () => {
    steps(["a", "exit 1"]);
    const gate = await runGate(dir, quiet);
    const d = { env: { OB_MODELS_FILE: join(dir, "models.jsonc") }, readers: async () => defaultReviewReaders(), probe: async () => "identity", now: () => new Date(), log: () => {}, cwd: dir, ob: () => ({ code: 0, out: "", err: "" }), gate: async () => gate } as unknown as ReviewRunDeps;
    await expect(reviewRun("APP-12", {}, d)).rejects.toThrow(`no leg ran; log: ${gate.result.steps[0]!.log}`);
  });
});

describe("a background child a step leaves behind", () => {
  test("a quiet one does not hold the gate open", async () => {
    steps(["a", 'sleep 30 & echo $! > "$OUT/pid"'], ["b", "echo next"]);
    const t0 = performance.now();
    const { code } = await cli();
    const wall = performance.now() - t0;
    process.kill(Number(readFileSync(join(out, "pid"), "utf8")));
    expect(code).toBe(0);
    expect(wall).toBeLessThan(15_000);
  });

  test("one that never stops writing does not hold the gate open", async () => {
    steps(["a", '(while :; do echo noise; done) & echo $! > "$OUT/pid"']);
    try {
      expect((await cli()).code).toBe(0);
    } finally {
      process.kill(Number(readFileSync(join(out, "pid"), "utf8")), "SIGKILL");
    }
  }, 15_000);

  test("one that writes after the gate has exited lives on, and its output is in the log", async () => {
    steps(["a", '(until test -e "$OUT/go"; do sleep 0.02; done; /bin/echo late && /bin/echo later && touch "$OUT/survived") & exit 0']);
    const { result } = JSON.parse(`{"result":${(await cli("--json")).stdout}}`);
    expect(result.ok).toBe(true);
    writeFileSync(join(out, "go"), "");
    await until("the child got past its writes", () => existsSync(join(out, "survived")));
    await until("the late output is in the log", () => readFileSync(result.steps[0].log, "utf8") === "late\nlater\n");
  }, 20_000);
});

describe("log upkeep", () => {
  test("pruning keeps the newest 20 runs and anything under 24 hours old", () => {
    const root = join(out, "logs");
    const hour = 3600;
    const make = (name: string, ageHours: number) => {
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(join(root, name, "1-a.log"), "x");
      const at = Date.now() / 1000 - ageHours * hour;
      utimesSync(join(root, name), at, at);
    };
    for (let i = 0; i < 25; i++) make(`old-${i}`, 48 + i);
    pruneRunLogs(root);
    expect(readdirSync(root).sort()).toEqual(Array.from({ length: 20 }, (_, i) => `old-${i}`).sort());
    for (let i = 0; i < 25; i++) make(`new-${i}`, i / 2);
    pruneRunLogs(root);
    expect(readdirSync(root).sort()).toEqual(Array.from({ length: 25 }, (_, i) => `new-${i}`).sort());
  });

  test.each([
    ["true", true],
    ["exit 4", false],
  ])("a log directory that cannot be made is one warning and `%s` keeps its verdict", async (run, ok) => {
    steps(["a", "true"], ["b", run]);
    mkdirSync(join(dir, ".git", "ob-gate"));
    writeFileSync(logs(), "a file, not a directory");
    const lines: string[] = [];
    const o = await runGate(dir, { log: (l) => lines.push(l) });
    expect(o.result.ok).toBe(ok);
    expect(o.result.log_dir).toBeUndefined();
    expect(gateLine(o)).not.toContain("log:");
    expect(lines.filter((l) => l.includes("warning"))).toHaveLength(1);
  });

  test("a step log that cannot be opened is one warning and the step still runs", async () => {
    steps(["a", "true"], ["b", 'touch "$OUT/ran"; exit 4']);
    const lines: string[] = [];
    const start = new Date();
    const o = await runGate(dir, {
      now: () => start,
      log: (l) => {
        lines.push(l);
        // the run directory goes away before the first step opens its log
        for (const run of readdirSync(logs())) rmSync(join(logs(), run), { recursive: true });
      },
    });
    expect(o.result).toMatchObject({ ok: false, failed: "b" });
    expect(existsSync(join(out, "ran"))).toBe(true);
    expect(o.result.steps.every((s) => s.log === undefined)).toBe(true);
    expect(lines.filter((l) => l.includes("warning"))).toHaveLength(1);
  });
});

const sample = {
  phase: "migration", at: 12000, end: 12001, pid: 12345, present: null, socket: null, query: null,
  backends: null, pulse: 250, memoryDeltaBytes: null, oomDelta: null, oomKillDelta: null,
  pending: [[42, "slotConnect", 12345]], events: [[42, "slotConnect", "begin", 12345]], lifecycle: {},
};
const safe = {
  phase: "migration", at: 12000, end: 12001, pulse: 250, present: null, socket: null, query: null,
  backends: null, pending: [[42, "slotConnect"]],
};
const frame = (fields = {}) => "pg-stall " + JSON.stringify({ ...sample, ...fields }) + "\n";

// Reap even grandchildren on cancellation. Only the disposable gate gets a new session.
const supervise = `
import ctypes, json, os, signal, subprocess, sys, time
from pathlib import Path

def stall_failure(raw, live):
    count = len(raw) if len(raw) <= 99 else "99+"
    first = raw[0] if raw and isinstance(raw[0], dict) else {}
    phase = "missing"
    if "phase" in first:
        phase = "document" if first["phase"] == "document" else "other"
    elapsed = first.get("at")
    if type(elapsed) is not int:
        elapsed = "unknown"
    elif not 0 <= elapsed <= 60_000:
        elapsed = "out-of-range"
    return (f"pg-stall count={count} phase={phase} elapsed_ms={elapsed} "
            f"progress_live={'pg-progress-live ' in live} stall_live={'pg-stall-live ' in live}")

assert ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) == 0 # PR_SET_CHILD_SUBREAPER
out = Path(os.environ["OUT"])
err = out / "stderr"
p = subprocess.Popen(["bun", sys.argv[1], "gate", "run"], start_new_session=True,
                     stdout=(out / "stdout").open("wb"), stderr=err.open("wb"))
group = p.pid
verified = os.getpgid(group) == os.getsid(group) == group != os.getpgrp()
def reap():
    p.poll()
    if p.returncode is None:
        return False
    try:
        while os.waitpid(-1, os.WNOHANG)[0]:
            pass
        return False
    except ChildProcessError:
        return True
try:
    assert verified
    phase = sys.argv[3]
    summary = out / "summary"
    late = phase in ("rollback", "storeClose")
    for _ in range(500):
        live = err.read_text()
        if p.poll() is not None or ((out / "waiting").exists() and
            (phase == "other" or ("pg-progress-live " in live and (phase != "test" or "pg-stall-live " in live)))):
            break
        time.sleep(.02)
    assert (out / "waiting").exists(), live
    if phase == "other":
        assert not summary.read_text() and "pg-progress-live " not in live
    else:
        snapshots = [json.loads(line.removeprefix("pg-progress-live ")) for line in live.splitlines() if line.startswith("pg-progress-live ")]
        assert len(snapshots) == 1 and snapshots[0]["runner"] == ("drain" if late else phase), (live, summary.read_text())
        assert "canary" not in live and "canary" not in summary.read_text()
        if late:
            snap = snapshots[0]
            assert snap["ordinal"] == 501 and not snap["exhausted"], snap
            event = snap["lastDrain"]
            assert event["generation"] == 501 and event["index"] == (1 if phase == "rollback" else 2), snap
            assert event["kind"] == phase and event["edge"] == "begin", snap
            assert summary.stat().st_size <= 128 * 1024
        if phase == "test":
            raw = [json.loads(line[9:]) for line in summary.read_text().splitlines() if line.startswith("pg-stall ")]
            assert len(raw) == 1 and raw[0]["phase"] == "document" and raw[0]["at"] >= 3000, stall_failure(raw, live)
            samples = [json.loads(line.removeprefix("pg-stall-live ")) for line in live.splitlines() if line.startswith("pg-stall-live ")]
            assert samples == [{k:raw[0][k] for k in sys.argv[4].split()}]
            assert "pg-progress observer ready" in summary.read_text()
    assert "buffered-marker" not in live, live
    assert p.poll() is None
    if sys.argv[2] == "cancel":
        os.killpg(group, signal.SIGTERM)
        assert p.wait(timeout=5) == -signal.SIGTERM
    else:
        (out / "go").touch()
        assert p.wait(timeout=5) == int(sys.argv[2])
        if phase == "acquired":
            assert "pg-progress runner error 0" in summary.read_text()
        if late:
            assert (out / "order").read_text() == "reset close "
            tail = summary.read_text().split("pg-progress runner drain 501\\n")[1]
            assert "pg-progress runner between 501" in tail
            assert [line[-2:] for line in tail.splitlines() if line.startswith("D")] == [
                "R+", "B+", "B-", "A+", "A-", "K+", "K-", "H+", "H-", "L+", "L-", "P+", "P-", "Q+", "Q-",
                "R-", "S+", "W+", "W-", "S-", "Z-"], tail
        if phase == "drain":
            assert all("pg-progress runner " + stage + " 1" in summary.read_text()
                       for stage in ("between", "shutdown", "finished"))
    for _ in range(300):
        if reap():
            break
        time.sleep(.01)
    assert reap(), "descendant still running before fallback cleanup"
finally:
    for sig in (signal.SIGTERM, signal.SIGKILL):
        if reap():
            break
        try:
            if verified:
                os.killpg(group, sig)
            else:
                p.send_signal(sig)
        except ProcessLookupError:
            pass
        for _ in range(100):
            if reap():
                break
            time.sleep(.01)
    assert reap(), "fixture descendant survived"
`;

// Stage the stream until the hold so the first 90-second snapshot cannot
// race warmup. All writes, including the prefix, spend the same runner budget.
function lateDrain(pg: string, phase: string) {
  writeFileSync(join(dir, "bunfig.toml"), `[test]
preload = ["./setup.ts", "${dirname(pg)}/preload.ts", "${pg}/warm.ts"]`);
  writeFileSync(join(dir, "setup.ts"), `
    process.env.GITHUB_STEP_SUMMARY = process.env.OUT + "/staged";
    await Bun.write(process.env.GITHUB_STEP_SUMMARY, "");
  `);
  writeFileSync(join(dir, "worker.test.ts"), `
    import { test } from "bun:test";
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
    import { drainProgress, runnerProgress } from "${pg}/stall-observer.ts";
    import { freshPgStore } from "${pg}/store.ts";
    const { OUT } = process.env;
    for (let cycle = 0; cycle < 100; cycle++) {
      for (const kinds of [["empty"], ["reset"], ["store"], ["independent"], ["reset", "store"]]) {
        runnerProgress("test");
        runnerProgress("drain");
        const trace = drainProgress();
        for (const kind of kinds) {
          trace(kind, "+");
          const steps = {
            reset: ["rollback", "session", "terminate", "shape", "seed", "probe", "delete", "sequences"],
            store: ["storeClose"], independent: ["close", "drop"],
          };
          for (const step of steps[kind] ?? []) {
            trace(step, "+");
            trace(step, "-");
          }
          trace(kind, "-");
        }
        if (kinds.includes("reset")) {
          trace("retire", "+");
          trace("retire", "-");
        }
        trace("return", "-");
        runnerProgress("between");
      }
    }
    test("canary", async () => {
      console.error("buffered-marker");
      const { sql, store } = await freshPgStore();
      for (const [object, key, name] of [[sql, "unsafe", "rollback"], [store, "close", "storeClose"]]) {
        const original = object[key].bind(object);
        object[key] = async (...args) => {
          object[key] = original;
          appendFileSync(OUT + "/order", name === "rollback" ? "reset " : "close ");
          if (name === "${phase}") {
            const path = OUT + "/summary";
            appendFileSync(path, readFileSync(process.env.GITHUB_STEP_SUMMARY));
            process.env.GITHUB_STEP_SUMMARY = path;
            writeFileSync(OUT + "/waiting", "");
            for (let i = 0; i < 750 && !existsSync(OUT + "/go"); i++) await Bun.sleep(20);
          }
          return original(...args);
        };
      }
    }, 18000);
  `);
}

for (const [phase, outcome] of [
  ["enter", "0"], ["acquired", "1"], ["test", "cancel"], ["drain", "0"], ["other", "0"],
  ["rollback", "0"], ["storeClose", "0"],
] as const) {
  test.skipIf(process.platform !== "linux")(`buffered Moon progress during ${phase} (${outcome})`, async () => {
    const project = phase === "other" ? "other" : "cli-db";
    mkdirSync(join(dir, ".moon"));
    writeFileSync(join(dir, ".moon/workspace.yml"), `projects: {${project}: '.'}\ntelemetry: false\n`);
    writeFileSync(join(dir, "moon.yml"), "tasks: {test: {command: 'bun test'}}\n");
    const pg = join(import.meta.dir, "pg");
    writeFileSync(join(dir, "bunfig.toml"), `[test]
preload = ["./setup.ts", "${pg}/warm.ts"]`);
    writeFileSync(join(dir, "setup.ts"), `
      import { mock } from "bun:test";
      import { existsSync, writeFileSync } from "node:fs";
      const { OUT, GITHUB_STEP_SUMMARY } = process.env;
      const phase = "${phase}";
      console.error("buffered-marker");
      if (process.env.MOON_TARGET !== "${project}:test" || process.env.MOON_PROJECT_ID !== "${project}" ||
          process.env.MOON_TASK_ID !== "test") throw Error("wrong task");
      if (phase !== "enter" && phase !== "other") process.env.GITHUB_STEP_SUMMARY = OUT + "/missing";
      const enable = name => { if (name === phase) process.env.GITHUB_STEP_SUMMARY = GITHUB_STEP_SUMMARY };
      export async function hold(name) {
        if (phase !== name) return;
        writeFileSync(OUT + "/waiting", "");
        for (let i = 0; i < 750; i++) {
          if (existsSync(OUT + "/go")) return;
          await Bun.sleep(20);
        }
        throw Error("fixture deadline");
      }
      mock.module("${pg}/cluster.ts", () => ({ sweepStalePgClusters() {} }));
      mock.module("${pg}/real-schema.ts", () => ({ async leaseRealPgDb() {
        await hold("enter");
        enable("acquired");
        return { async release() { await hold("acquired"); ${outcome === "1" ? 'throw Error("canary")' : ""} } };
      }}));
      mock.module("${pg}/harness.ts", () => ({ releasePgLeases: () => hold("drain"), stopPgHarness() {} }));
      (await import("${pg}/hooks.ts")).installPgTestHooks();
      export { enable };
    `);
    writeFileSync(join(dir, "worker.test.ts"), `
      import { test } from "bun:test";
      import { enable, hold } from "./setup.ts";
      import { observeLease } from "${pg}/stall-observer.ts";
      enable("test");
      test("canary", async () => {
        const finish = await observeLease("document");
        try { await hold("test"); await hold("other"); }
        finally { await finish(); }
        enable("drain");
      }, 18000);
    `);
    if (phase === "rollback" || phase === "storeClose") lateDrain(pg, phase);
    steps(["moon", `bunx moon run --output-style buffer ${project}:test`]);
    symlinkSync(join(import.meta.dir, "../../../node_modules"), join(dir, "node_modules"));
    const summary = join(out, "summary");
    writeFileSync(summary, "");
    const proc = Bun.spawn(["/usr/bin/python3", "-I", "-c", supervise, CLI, outcome, phase, Object.keys(safe).join(" ")], {
      cwd: dir, stderr: "pipe", env: {
        PATH: process.env.PATH, HOME: out, OUT: out, MOON_OFFLINE: "true",
        ...hosted, GITHUB_STEP_SUMMARY: summary,
      },
    });
    const error = await new Response(proc.stderr).text();
    if (await proc.exited) throw new Error(error);
    if (outcome !== "cancel") {
      const stderr = readFileSync(join(out, "stderr"), "utf8");
      expect(stderr).toContain("buffered-marker");
      if (outcome === "1") expect(stderr).toContain("canary");
      if (phase === "other") expect(readFileSync(summary, "utf8")).toBe("");
    }
  }, 22000);
}

const hosted = { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "slashsuite/omnislash" };
const totals = {
  total: 1, active: 1, idle: 0, transaction: 0, lock: 0, lightweight: 0, io: 0, client: 0, ipc: 1,
  blockers: 0, creating: 1, checkpointStart: 1, checkpointDone: 0, otherIpc: 0, checkpointers: 1,
};

describe("step summary tail", () => {
  let path: string;
  let lines: string[];
  const collect = (line: string) => {
    lines.push(line);
    return line.length;
  };
  const append = (data: string) => {
    appendFileSync(path, data);
    jest.advanceTimersByTime(250);
  };
  beforeEach(() => {
    path = join(out, "summary");
    lines = [];
    jest.useFakeTimers();
  });
  afterEach(() => { jest.useRealTimers(); });

  test("only complete appended observer records, rebuilt without identifiers or arbitrary text", () => {
    writeFileSync(path, frame() + "partial");
    const stop = watchPgStalls("moon", { ...hosted, GITHUB_STEP_SUMMARY: path }, collect);
    try {
      append(frame() + "unrelated\npg-stall {\n" + "x".repeat(5000));
      append(frame() + frame({ events: ["canary".repeat(700)] }));
      for (const invalid of [
        { extra: 1 }, { phase: "canary" }, { pulse: -1 }, { at: 1.5 }, { end: 1e9 }, { present: 1 },
        { socket: "canary" }, { query: {} }, { pending: [[1, "canary", null]] }, { pending: [[-1, "wait", 1]] },
        { pending: Array(33).fill([1, "wait", null]) }, { backends: { ...totals, extra: 0 } },
        { backends: { ...totals, blockers: null } }, { backends: { ...totals, creating: 1e9 } },
      ]) append(frame(invalid));
      const valid = frame({ events: ["canary"], lifecycle: { exit: "canary" }, pending: [[42, "slotConnect", 12345]] });
      append(valid.slice(0, -1));
      expect(lines).toEqual([]);
      append("\n" + frame({ pulse: null }) + frame({ pulse: 0, present: true, socket: "ok", query: "ok", backends: totals }));
      expect(lines).toEqual([
        safe, { ...safe, pulse: null }, { ...safe, pulse: 0, present: true, socket: "ok", query: "ok", backends: totals },
      ].map((row) => "pg-stall-live " + JSON.stringify(row) + "\n"));
    } finally {
      stop();
    }
  });

  test("coalesces progress, ages unchanged input and never catches up in bursts", () => {
    writeFileSync(path, "");
    let now = 0;
    const stop = watchPgStalls("moon", { ...hosted, GITHUB_STEP_SUMMARY: path }, collect, () => now);
    const poll = (ms: number) => { now = ms; jest.advanceTimersByTime(250); };
    const snapshot = () => JSON.parse(lines.at(-1)!.slice("pg-progress-live ".length));
    try {
      append("pg-progress observer canary\npg-progress runner test 100000\npg-progress runner test -1\n"
        + "pg-progress observer ready " + "x".repeat(5000) + "\npg-progress runner te");
      expect(lines).toEqual([]);
      append("st 4\npg-progress observer ready\npg-progress runner drain 4\n");
      expect(snapshot()).toEqual({ runner: "drain", ordinal: 4, observer: "ready", ageSeconds: 0, exhausted: false });
      poll(89999);
      expect(lines).toHaveLength(1);
      poll(90000);
      expect(snapshot().ageSeconds).toBe(90);
      poll(180000);
      expect(snapshot().ageSeconds).toBe(180);
      append("pg-progress observer exhausted\n");
      poll(900000);
      poll(900001);
      expect(lines).toHaveLength(4);
      expect(snapshot()).toMatchObject({ runner: "drain", exhausted: true, ageSeconds: 720 });
      for (let i = 1; i <= 22; i++) poll(900000 + i * 90000);
      expect(lines).toHaveLength(20);
      append(frame());
      expect(lines.at(-1)).toStartWith("pg-stall-live ");
    } finally { stop(); }
  });

  test("a drain ages independently and loses attribution on a gap, stale generation or exhaustion", () => {
    writeFileSync(path, "");
    let now = 0;
    const stop = watchPgStalls("moon", { ...hosted, GITHUB_STEP_SUMMARY: path }, collect, () => now);
    const snapshot = () => JSON.parse(lines.at(-1)!.slice("pg-progress-live ".length));
    try {
      append("pg-progress runner drain 1\nD1.1R+\nD1.2B");
      expect(snapshot().lastDrain).toBeUndefined();
      now += 90000;
      append("+\n");
      expect(snapshot().lastDrain).toEqual({ generation: 1, index: 1, kind: "rollback", edge: "begin", ageSeconds: 0 });
      now += 90000;
      append("pg-progress observer disarm\n");
      expect(snapshot()).toMatchObject({ observer: "disarm", ageSeconds: 0, lastDrain: { ageSeconds: 90 } });
      let generation = 1;
      for (const bad of ["D2.2canary!", "D1.2R-", "D4.3R-", "D5.2W+", "pg-progress observer exhausted"]) {
        const id = ++generation;
        now += 90000;
        append(`pg-progress runner drain ${id}\nD${id}.1R+\n${bad}\nD${id}.2R-\n`);
        expect(snapshot().lastDrain).toBeUndefined();
      }
      expect(snapshot().exhausted).toBe(true);
      append(frame());
      expect(lines.at(-1)).toStartWith("pg-stall-live ");
      expect(lines.join("")).not.toContain("canary");
    } finally { stop(); }
  });

  test("only valid stall samples and ordered substeps preserve attribution", () => {
    writeFileSync(path, "");
    let now = 0;
    const stop = watchPgStalls("moon", { ...hosted, GITHUB_STEP_SUMMARY: path }, collect, () => now);
    const snapshot = () => JSON.parse(lines.at(-1)!.slice("pg-progress-live ".length));
    try {
      append("pg-progress runner drain 1\nD1.1I+\nD1.2D+\n");
      expect(snapshot().lastDrain).toBeUndefined();
      now += 90000;
      append("pg-progress runner drain 2\nD2.1R+\npg-stall D2.2R-\n");
      expect(snapshot().lastDrain).toBeUndefined();
      now += 90000;
      append("pg-progress runner drain 3\nD3.1R+\nD3.2B+\nD3.3B-\nD3.4K+\n");
      expect(snapshot().lastDrain).toBeUndefined();
      now += 90000;
      append("pg-progress runner drain 4\nD4.1I+\nD4.2C+\nD4.3C!\n" + frame() + "D4.4D+\n");
      expect(snapshot().lastDrain).toMatchObject({ kind: "drop", edge: "begin" });
      let id = 4;
      for (const [sequence, expected] of [
        ["E+ E! Z-", undefined], ["E+ E- Z!", undefined], ["R+ R- F+ F! Z-", undefined],
        ["T+ T! Z-", "end"], ["R+ R! Z!", "error"],
      ] as const) {
        now += 90000;
        id++;
        const events = sequence.split(" ").map((event, i) => `D${id}.${i + 1}${event}\n`);
        append(`pg-progress runner drain ${id}\n` + events.join(""));
        expect(snapshot().lastDrain?.edge).toBe(expected);
      }
    } finally { stop(); }
  });

  test("already released entries still count toward the next callback index", () => {
    writeFileSync(path, "");
    const stop = watchPgStalls("moon", { ...hosted, GITHUB_STEP_SUMMARY: path }, collect);
    try {
      append("pg-progress runner drain 1\nD1.1T+\nD1.2T-\nD1.3I+\nD1.4I-\nD1.5S+\nD1.6S-\nD1.7T+\n");
      expect(JSON.parse(lines.at(-1)!.slice("pg-progress-live ".length)).lastDrain)
        .toMatchObject({ kind: "tracked", index: 4, edge: "begin" });
    } finally { stop(); }
  });

  test("return survives between, but stale drains and capped input lose their last transition", () => {
    writeFileSync(path, "");
    let now = 0;
    const stop = watchPgStalls("moon", { ...hosted, GITHUB_STEP_SUMMARY: path }, collect, () => now);
    const snapshot = () => JSON.parse(lines.at(-1)!.slice("pg-progress-live ".length));
    try {
      append("pg-progress runner drain 1\nD1.1E+\nD1.2E-\nD1.3Z-\npg-progress runner between 1\n");
      expect(snapshot().lastDrain).toMatchObject({ kind: "return", index: 0, edge: "end" });
      now += 90000;
      append("pg-progress runner drain 1\nD1.1S+\n");
      expect(snapshot().lastDrain).toBeUndefined();
      now += 90000;
      append("pg-progress runner drain 2\nD2.1T+\n" + "x".repeat(1024 * 1024 + 1));
      jest.advanceTimersByTime(5000);
      expect(snapshot().ordinal).toBe(2);
      expect(snapshot().lastDrain).toBeUndefined();
    } finally { stop(); }
  });

  test("fragmented progress reserves exactly its own input without extending the stall boundary", () => {
    const marker = "pg-progress runner between 1234\n";
    const budget = 256 * 1024;
    const full = marker.repeat(budget / marker.length);
    expect(full.length).toBe(budget);
    for (const extra of ["", marker]) {
      writeFileSync(path, "");
      lines = [];
      const stop = watchPgStalls("moon", { ...hosted, GITHUB_STEP_SUMMARY: path }, collect);
      try {
        append(full.slice(0, 7));
        append(full.slice(7) + extra + "x".repeat(1024 * 1024 - frame().length - 1) + "\n" + frame() + frame());
        jest.advanceTimersByTime(6000);
        expect(lines[0]).toStartWith("pg-progress-live ");
        expect(lines.filter(line => line.startsWith("pg-stall-live "))).toHaveLength(extra ? 0 : 1);
      } finally { stop(); }
    }
  });

  test("unusable progress capacity is exhausted even with a byte left", () => {
    writeFileSync(path, "");
    let now = 0;
    const stop = watchPgStalls("moon", { ...hosted, GITHUB_STEP_SUMMARY: path }, collect, () => now);
    try {
      append("pg-progress runner between 1234\n".repeat(8191) + "pg-progress runner between 123\n"
        + "pg-progress observer ready\n" + frame());
      jest.advanceTimersByTime(1500);
      expect(lines.at(-1)).toStartWith("pg-stall-live ");
      now = 90000;
      jest.advanceTimersByTime(250);
      expect(lines.at(-1)).toContain('"exhausted":true');
    } finally { stop(); }
  });

  test("per-turn and cumulative input limits, truncation and failed writes stop polling", () => {
    const start = (emit = collect) => {
      writeFileSync(path, "");
      return watchPgStalls("moon", { ...hosted, GITHUB_STEP_SUMMARY: path }, emit);
    };
    start();
    append("x".repeat(65535) + "\n" + frame());
    expect(lines).toHaveLength(0);
    jest.advanceTimersByTime(250);
    expect(lines).toHaveLength(1);
    writeFileSync(path, "");
    jest.advanceTimersByTime(250);
    append(frame());
    expect(lines).toHaveLength(1);
    start();
    append("x".repeat(1024 * 1024 - 1) + "\n" + frame());
    jest.advanceTimersByTime(5000);
    expect(lines).toHaveLength(1);
    start(() => { throw new Error("write failed"); });
    append(frame());
    expect(jest.getTimerCount()).toBe(0);
  });

  test("separate record and byte budgets", () => {
    writeFileSync(path, "");
    const env = { ...hosted, GITHUB_STEP_SUMMARY: path };
    const stopRecords = watchPgStalls("moon", env, collect);
    append("pg-progress runner test 1\n" + frame().repeat(33));
    expect(lines.filter(line => line.startsWith("pg-stall-live "))).toHaveLength(32);
    expect(lines.at(-1)).toStartWith("pg-progress-live ");
    stopRecords();
    lines = [];
    const stopBytes = watchPgStalls("moon", env, collect);
    append(frame({ backends: totals, pending: Array(32).fill([11000, "templateConnect", null]) }).repeat(32));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThan(32);
    expect(lines.join("").length).toBeLessThanOrEqual(32768);
    const count = lines.length;
    append(frame() + "pg-progress runner drain 1\n");
    expect(lines).toHaveLength(count + 1);
    expect(lines.at(-1)).toStartWith("pg-progress-live ");
    stopBytes();
    expect(jest.getTimerCount()).toBe(0);
  });

  test("only the hosted moon step with a regular summary starts a reader", () => {
    const link = path + ".link";
    const fifo = path + ".fifo";
    writeFileSync(path, "");
    symlinkSync(path, link);
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    for (const value of ["", "relative", path + "\0", path + ".missing", dir, link, fifo]) {
      watchPgStalls("moon", { ...hosted, GITHUB_STEP_SUMMARY: value }, collect);
    }
    const env = { ...hosted, GITHUB_STEP_SUMMARY: path };
    watchPgStalls("other", env, collect);
    watchPgStalls("moon", { ...env, GITHUB_ACTIONS: "false" }, collect);
    watchPgStalls("moon", { ...env, GITHUB_REPOSITORY: "other" }, collect);
    append(frame());
    expect(lines).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });
});

test.skipIf(process.platform !== "linux")("the surviving gate closes the summary and clears polling on exit and spawn error", () => {
  const summary = join(out, "summary");
  writeFileSync(summary, "");
  steps(["moon", "true"]);
  const probe = `
    import { runGate } from ${JSON.stringify(join(import.meta.dir, "../src/commands/gate.ts"))};
    import { readdirSync, readlinkSync, writeFileSync } from "node:fs";
    import assert from "node:assert/strict";
    const open = () => readdirSync("/proc/self/fd").some(fd => {
      try { return readlinkSync("/proc/self/fd/" + fd) === process.env.GITHUB_STEP_SUMMARY; }
      catch { return false; }
    });
    const timers = new Set();
    const { setInterval, clearInterval } = globalThis;
    let starts = 0;
    globalThis.setInterval = (...args) => {
      const timer = setInterval(...args);
      if (open()) {
        starts++;
        timers.add(timer);
      }
      return timer;
    };
    globalThis.clearInterval = timer => {
      timers.delete(timer);
      clearInterval(timer);
    };
    const run = () => runGate(process.cwd(), { force: true, log() {} });
    assert.equal((await run()).result.ok, true);
    assert.equal(starts, 1);
    assert.equal(open(), false);
    assert.equal(timers.size, 0);
    writeFileSync("gate.json", JSON.stringify({ steps: [{ name: "moon", run: "true", env: { PATH: process.cwd() } }] }));
    await assert.rejects(run, /ENOENT|not found/);
    assert.equal(starts, 2);
    assert.equal(open(), false);
    assert.equal(timers.size, 0);
  `;
  const child = Bun.spawnSync(["bun", "-e", probe], {
    cwd: dir, env: { PATH: process.env.PATH, ...hosted, GITHUB_STEP_SUMMARY: summary },
  });
  expect(child.stderr.toString()).toBe("");
  expect(child.exitCode).toBe(0);
});
