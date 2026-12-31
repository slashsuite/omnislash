import { activityQuery, observer, schedules, timed } from "../../../apps/cli/test/pg/stall-observer.ts";
import { watchPgStalls } from "../../../apps/cli/src/pg-stall-log.ts";
import { describe, expect, jest, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { SQL } from "bun";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pgClusterRoot, pgDefaultParent, resolvePgBinDir, sweepStalePgClusters } from "../../../apps/cli/test/pg/cluster.ts";
import { freshPgStore } from "../../../apps/cli/test/pg/store.ts";
import { releasePgLeases, trackPgRelease, freshPgDatabase, freshPgDb, pgClusterDir, pgHarnessStarted } from "../../../apps/cli/test/pg/harness.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";

/**
 * The Postgres test harness (325). The four properties it has to have, each proved rather than asserted in
 * a comment: real isolation, a cost the suite can afford (guarded by pool identity, not by timing), no
 * network, and no leaks.
 *
 * These are the tests that actually start a postmaster, so they carry a spawn budget. The budget matters
 * more than usual here: bun's test runner kills a timed-out test's spawned children, and a run that does
 * that to the postmaster loses the cluster mid-suite.
 */

const PG_BUDGET = spawnBudget(3);

describe("isolation", () => {
  test("two leases held at once cannot see each other's rows", async () => {
    const a = await freshPgDb();
    const b = await freshPgDb();
    try {
      expect(a.name).not.toBe(b.name);

      await a.sql.unsafe(`INSERT INTO item (title, project) VALUES ('only-in-a', 'a')`);
      await b.sql.unsafe(`INSERT INTO item (title, project) VALUES ('only-in-b', 'b')`);

      const inA = (await a.sql.unsafe(`SELECT title FROM item ORDER BY title`)) as { title: string }[];
      const inB = (await b.sql.unsafe(`SELECT title FROM item ORDER BY title`)) as { title: string }[];

      expect(inA.map((r) => r.title)).toEqual(["only-in-a"]);
      expect(inB.map((r) => r.title)).toEqual(["only-in-b"]);
    } finally {
      await a.release();
      await b.release();
    }
  }, PG_BUDGET);

  test("a lease cannot reach another lease's database even deliberately", async () => {
    const a = await freshPgDb();
    const b = await freshPgDb();
    try {
      await b.sql.unsafe(`INSERT INTO item (title) VALUES ('b-secret')`);
      let reason = "";
      try {
        await a.sql.unsafe(`SELECT title FROM ${b.name}.public.item`);
      } catch (err) {
        reason = (err as Error).message;
      }
      // The boundary is Postgres's own: a connection cannot address a second database at all.
      expect(reason).toContain("cross-database references are not implemented");
    } finally {
      await a.release();
      await b.release();
    }
  }, PG_BUDGET);

  test("a released lease hands the next test an empty database", async () => {
    const first = await freshPgDb();
    const name = first.name;
    await first.sql.unsafe(`INSERT INTO item (title) VALUES ('leftover')`);
    await first.sql.unsafe(`INSERT INTO fixture_0 (name) VALUES ('leftover')`);
    await first.release();

    // The pool hands back the first free slot, so this is the database just released -- the case that
    // matters, since a fresh one would be empty whatever the reset did.
    const second = await freshPgDb();
    try {
      expect(second.name).toBe(name);
      const items = (await second.sql.unsafe(`SELECT count(*)::int AS n FROM item`)) as { n: number }[];
      const others = (await second.sql.unsafe(`SELECT count(*)::int AS n FROM fixture_0`)) as { n: number }[];
      expect(items[0]!.n).toBe(0);
      expect(others[0]!.n).toBe(0);
    } finally {
      await second.release();
    }
  }, PG_BUDGET);

  test("identity sequences restart, so ids are stable test to test", async () => {
    const first = await freshPgDb();
    const firstId = (await first.sql.unsafe(
      `INSERT INTO item (title) VALUES ('a') RETURNING id`,
    )) as { id: number }[];
    await first.release();

    const second = await freshPgDb();
    try {
      const secondId = (await second.sql.unsafe(
        `INSERT INTO item (title) VALUES ('a') RETURNING id`,
      )) as { id: number }[];
      expect(secondId[0]!.id).toBe(firstId[0]!.id);
    } finally {
      await second.release();
    }
  }, PG_BUDGET);

  test("a write made by ANOTHER backend is still cleaned up", async () => {
    const lease = await freshPgDb();
    const name = lease.name;
    // Taking `options` (or `url`) is what a test does to hand the database to a second connection. It marks
    // the lease, because that backend's statistics are not this one's to read, so the reset stops trusting
    // them and truncates every table instead.
    const other = new SQL({ ...lease.options, max: 1 });
    await other.unsafe(`INSERT INTO item (title) VALUES ('from-another-backend')`);
    await other.end();
    await lease.release();

    const next = await freshPgDb();
    try {
      expect(next.name).toBe(name);
      const rows = (await next.sql.unsafe(`SELECT count(*)::int AS n FROM item`)) as { n: number }[];
      expect(rows[0]!.n).toBe(0);
    } finally {
      await next.release();
    }
  }, PG_BUDGET);

  test("the URL handed to a subprocess names the socket, never a host", async () => {
    const lease = await freshPgDb();
    try {
      expect(lease.url).toStartWith("postgresql://ob@/");
      expect(lease.url).toContain(`host=${encodeURIComponent(pgClusterDir()!)}`);
    } finally {
      await lease.release();
    }
  }, PG_BUDGET);

  test("freshPgDatabase gives a database nothing else in the run shares", async () => {
    const own = await freshPgDatabase();
    const lease = await freshPgDb();
    try {
      expect(own.name).not.toBe(lease.name);
      await own.sql.unsafe(`INSERT INTO item (title) VALUES ('private')`);
      const inLease = (await lease.sql.unsafe(`SELECT count(*)::int AS n FROM item`)) as { n: number }[];
      expect(inLease[0]!.n).toBe(0);
    } finally {
      await lease.release();
      await own.drop();
    }
  }, PG_BUDGET);

  test("freshPgDatabase({ empty: true }) has no schema, for the migration-machinery tests", async () => {
    const own = await freshPgDatabase({ empty: true });
    try {
      const tables = (await own.sql.unsafe(
        `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`,
      )) as { n: number }[];
      expect(tables[0]!.n).toBe(0);
    } finally {
      await own.drop();
    }
  }, PG_BUDGET);
});

describe("cost", () => {
  // No wall-clock bound is asserted: runner load moves timings and a timing bound flakes (OB-1978). Reuse is
  // proven by identity: each leased database's oid must already exist before the rounds. That also catches a
  // drop-and-recreate under the same name, which keeps the name but changes the oid.
  test("acquiring a database reuses a pooled database and never creates one", async () => {
    let pooledOids: Set<number>;
    const warm = await freshPgDb();
    try {
      const pool = (await warm.sql.unsafe(`SELECT oid::int AS oid FROM pg_database`)) as { oid: number }[];
      pooledOids = new Set(pool.map((r) => r.oid));
    } finally {
      await warm.release();
    }

    for (let i = 0; i < 30; i++) {
      const lease = await freshPgDb();
      try {
        const [row] = (await lease.sql.unsafe(
          `SELECT oid::int AS oid FROM pg_database WHERE datname = current_database()`,
        )) as { oid: number }[];
        expect(pooledOids.has(row!.oid)).toBe(true);
        await lease.sql.unsafe(`INSERT INTO item (title) VALUES ('x')`);
        await lease.sql.unsafe(`INSERT INTO note (item_id, body) VALUES (1, 'x')`);
      } finally {
        await lease.release();
      }
    }
  }, spawnBudget(6));
});

describe("hermetic", () => {
  test("the binaries are a local package, not something fetched at test time", () => {
    const binDir = resolvePgBinDir();
    expect(existsSync(join(binDir, "initdb"))).toBe(true);
    expect(existsSync(join(binDir, "postgres"))).toBe(true);
  });

  test("the cluster listens on a unix socket only, so no live database is reachable", async () => {
    const lease = await freshPgDb();
    try {
      // An empty `listen_addresses` means no TCP listener at all: there is no host and no port to point at
      // the Mac's Postgres or the server's, by accident or otherwise.
      const rows = (await lease.sql.unsafe(`SHOW listen_addresses`)) as { listen_addresses: string }[];
      expect(rows[0]!.listen_addresses).toBe("");
      const local = (await lease.sql.unsafe(`SELECT inet_server_addr() IS NULL AS local`)) as {
        local: boolean;
      }[];
      expect(local[0]!.local).toBe(true);
    } finally {
      await lease.release();
    }
  }, PG_BUDGET);

  test("the cluster's data directory is this process's own throwaway tree", async () => {
    const lease = await freshPgDb();
    try {
      const rows = (await lease.sql.unsafe(`SHOW data_directory`)) as { data_directory: string }[];
      expect(rows[0]!.data_directory).toBe(join(pgClusterDir()!, "data"));
      expect(rows[0]!.data_directory.startsWith(pgClusterRoot())).toBe(true);
    } finally {
      await lease.release();
    }
  }, PG_BUDGET);
});

describe("teardown", () => {
  test("the sweep removes an orphaned tree whose postmaster is gone", () => {
    const root = mkdtempSync(join(tmpdir(), "ob-pg-sweep-"));
    const prev = process.env.OMNISLASH_TEST_PG_ROOT;
    process.env.OMNISLASH_TEST_PG_ROOT = root;
    try {
      const orphan = join(pgClusterRoot(), "ob-pg-orphan");
      mkdirSync(join(orphan, "data"), { recursive: true });
      // A pid file naming a process that is not a postgres: what `kill -9` leaves behind.
      writeFileSync(join(orphan, "data", "postmaster.pid"), `999999\n${join(orphan, "data")}\n`);

      // Nothing is removed while it is young, so a sibling run still inside initdb is never deleted from
      // underneath it.
      expect(sweepStalePgClusters(0, 60_000)).toEqual([]);
      expect(existsSync(orphan)).toBe(true);

      expect(sweepStalePgClusters(0, 0)).toEqual([orphan]);
      expect(existsSync(orphan)).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.OMNISLASH_TEST_PG_ROOT;
      else process.env.OMNISLASH_TEST_PG_ROOT = prev;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the sweep leaves a young tree alone, whatever the grace period", () => {
    const root = mkdtempSync(join(tmpdir(), "ob-pg-sweep-"));
    const prev = process.env.OMNISLASH_TEST_PG_ROOT;
    process.env.OMNISLASH_TEST_PG_ROOT = root;
    try {
      const live = join(pgClusterRoot(), "ob-pg-live");
      mkdirSync(join(live, "data"), { recursive: true });
      writeFileSync(join(live, "data", "postmaster.pid"), `999999\n${join(live, "data")}\n`);
      expect(sweepStalePgClusters(60_000, 60_000)).toEqual([]);
      expect(existsSync(live)).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.OMNISLASH_TEST_PG_ROOT;
      else process.env.OMNISLASH_TEST_PG_ROOT = prev;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("this run's cluster lives under the shared parent, not inside the run scratch", async () => {
    await (await freshPgDb()).release();
    expect(pgHarnessStarted()).toBe(true);
    const mine = pgClusterDir()!;
    expect(existsSync(mine)).toBe(true);
    // Inside the run scratch it would be removed by that tree's `rmSync`, which deletes an orphaned
    // postmaster's data directory while leaving the postmaster itself running: a leaked Postgres per
    // killed run, and the exact thing the sweep exists to catch.
    expect(mine.startsWith(pgClusterRoot())).toBe(true);
    expect(mine.startsWith(process.env.TMPDIR ?? "\0")).toBe(false);
    expect(readdirSync(pgClusterRoot())).toContain(mine.slice(pgClusterRoot().length + 1));
  }, PG_BUDGET);

  test("stopping the harness removes the cluster tree and its postmaster", async () => {
    const { stopPgHarness } = await import("../../../apps/cli/test/pg/harness.ts");
    await (await freshPgDb()).release();
    const dir = pgClusterDir()!;
    expect(existsSync(dir)).toBe(true);
    await stopPgHarness();
    expect(pgHarnessStarted()).toBe(false);
    expect(existsSync(dir)).toBe(false);
    // And it comes back, so a stop mid-run is survivable rather than terminal.
    const again = await freshPgDb();
    try {
      expect(pgClusterDir()).not.toBe(dir);
    } finally {
      await again.release();
    }
  }, spawnBudget(6));
});

// OB-2029. On a disk filesystem the cluster's checkpoints wait in writeback under load (a first lease took
// up to 10.8s on btrfs), so the cluster goes on tmpfs where the machine has a usable one.
describe("pgDefaultParent (OB-2029)", () => {
  const TMPFS = 0x01021994;
  const BTRFS = 0x9123683e;
  const roomy = { type: TMPFS, freeBytes: 8 * 1024 ** 3, noexec: false };

  test("a tmpfs /dev/shm with room holds the clusters, noexec or not", () => {
    expect(pgDefaultParent(roomy)).toBe("/dev/shm");
    expect(pgDefaultParent({ ...roomy, noexec: true })).toBe("/dev/shm");
  });

  test("no usable tmpfs keeps /tmp", () => {
    expect(pgDefaultParent({ ...roomy, type: BTRFS })).toBe("/tmp");
    expect(pgDefaultParent({ ...roomy, freeBytes: 64 * 1024 ** 2 })).toBe("/tmp");
    expect(pgDefaultParent(null)).toBe("/tmp");
  });
});

test("stage timing preserves results and exceptions without forwarding their contents", async () => {
  const events: unknown[][] = [];
  const record = (stage: string, result: string, ordinal?: number) => events.push([stage, result, ordinal]);
  const result = { data: "fixture canary" };
  expect(await timed("chain", async () => result, 8, record)).toBe(result);
  const failure = Object.assign(new Error("query canary"), { code: "ETIMEDOUT" });
  await expect(timed("connect", async () => { throw failure; }, undefined, record)).rejects.toBe(failure);
  const opaque = { get code() { throw new Error("credential canary"); } };
  let caught: unknown;
  try {
    await timed("drop", () => { throw opaque; }, undefined, record);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(opaque);
  expect(events).toEqual([
    ["chain", "begin", 8], ["chain", "end", 8],
    ["connect", "begin", undefined], ["connect", "timeout", undefined],
    ["drop", "begin", undefined], ["drop", "error", undefined],
  ]);
});

test("activity counts isolate active database creation from unrelated and stale IPC waits", async () => {
  const lease = await freshPgDb();
  try {
    const [live] = await lease.sql.unsafe(activityQuery);
    expect(Number(live.checkpointers)).toBe(1);
    expect(Number(live.creating)).toBe(0);
    expect(Number(live.idle)).toBeGreaterThan(0);

    // Use the same filters and projection against deterministic backend snapshots.
    const snapshot = activityQuery.replace("FROM pg_stat_activity", `FROM (VALUES
      (1,'client backend','active',' CREATE  DATABASE canary','IPC','CheckpointStart'),
      (2,'client backend','active','create database canary','IPC','CheckpointDone'),
      (3,'client backend','active','CREATE DATABASE canary','IPC','CheckpointDone'),
      (4,'client backend','active','CREATE DATABASE canary','IPC','secret wait'),
      (5,'client backend','active','SELECT canary','IPC','CheckpointStart'),
      (6,'client backend','idle','CREATE DATABASE canary','IPC','CheckpointDone'),
      (7,'checkpointer',NULL,NULL,'IPC','CheckpointDone')
    ) AS fixture(pid,backend_type,state,query,wait_event_type,wait_event)`);
    const [counts] = await lease.sql.unsafe(snapshot);
    expect(Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Number(v)]))).toEqual({
      total: 6, active: 5, idle: 1, transaction: 0, lock: 0, lightweight: 0, io: 0, client: 0,
      ipc: 6, blockers: 0, creating: 4, checkpointStart: 1, checkpointDone: 2, otherIpc: 1, checkpointers: 1,
    });
    const [empty] = await lease.sql.unsafe(activityQuery.replace("pid <> pg_backend_pid()", "false"));
    expect(Object.values(empty).every((n) => Number(n) === 0)).toBe(true);
  } finally {
    await lease.release();
  }
});

test.skipIf(process.platform !== "linux")("observer deadlines, bounded history and disarm with a controlled boot clock", () => {
  // Advance only when the child would wait for input. Keep stderr delivery real.
  const clock = `
import time, select, os
real_write = os.write
def write(fd, line):
    if line.startswith(b"pg-progress "):
        if short:
            return real_write(fd, line[:12])
        raise OSError()
    return real_write(fd, line)
os.write = write
now = 0
time.clock_gettime = lambda _: now
real_select = select.select
def advance(r,w,x,delay):
    global now
    if w:
        return real_select(r,w,x,delay)
    now += delay
    return [],[],[]
select.select = advance
`;
  const root = mkdtempSync(join(tmpdir(), "pg-summary-"));
  const summary = join(root, "summary");
  const run = (phase: keyof typeof schedules, complete?: number, overlap = false) => {
    writeFileSync(summary, "");
    const live: number[] = [];
    const stop = watchPgStalls("moon", {
      GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "slashsuite/omnislash", GITHUB_STEP_SUMMARY: summary,
    }, (line) => {
      live.push(JSON.parse(line.slice("pg-stall-live ".length)).at);
      return line.length;
    });
    const frames = [
      [process.pid, 0, null, null, summary, phase, schedules[phase], true],
      ...Array.from({ length: 45 }, (_, i) => [i, "slotConnect", "begin", null, i]),
      [46, "canary", "begin", null, 46],
      [47, "connect", "canary", null, 47],
      [48, "connect", "begin", "canary", 48],
      ...(complete ? [[complete, "complete", "end", null, null]] : []),
      ...(overlap ? [[complete, "document", 3000]] : []),
    ];
    const child = Bun.spawnSync(["/usr/bin/python3", "-I", "-S", "-c", clock + (overlap ? "\nshort = True\n" : "\nshort = False\n") + (complete ? `\nnow = ${complete / 1000}\n` : "") + observer], {
      stdin: Buffer.from(frames.map((f) => JSON.stringify(f)).join("\n") + "\n"),
    });
    jest.advanceTimersByTime(250);
    stop();
    expect(child.exitCode).toBe(0);
    expect(readFileSync(summary, "utf8")).toBe((overlap ? "pg-progress \n" : "") + child.stderr.toString());
    const times = child.stderr.toString().split("\n").filter(Boolean).map((line) => {
      expect(line).not.toContain("canary");
      expect(line.length).toBeLessThanOrEqual(4095);
      expect(line.startsWith("pg-stall ")).toBe(true);
      const sample = JSON.parse(line.slice(9));
      expect(sample).toMatchObject({ pid: null, socket: null, query: null, backends: null });
      if (overlap && sample.phase === "document") {
        expect(sample.events).toEqual([]);
        return sample.at;
      }
      expect(sample.phase).toBe(phase);
      expect(sample.events).toHaveLength(32);
      expect(sample.pending).toHaveLength(32);
      return sample.at;
    });
    expect(live).toEqual(times);
    return times;
  };
  jest.useFakeTimers();
  try {
    expect(run("migration")).toEqual([12000, 18000, 20500, 25000, 31000]);
    expect(run("document")).toEqual([3000]);
    expect(run("cleanup")).toEqual([3000]);
    expect(run("export")).toEqual([60000]);
    expect(run("document", 50)).toEqual([]);
    expect(run("export", 50)).toEqual([]);
    expect(run("document", 3100)).toEqual([3100]);
    expect(run("export", 60100)).toEqual([60100]);
    expect(run("migration", 1000, true)).toEqual([3000, 12000, 18000, 20500, 25000, 31000]);
  } finally {
    jest.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "linux")("a fast migration hands observation to a single lease child", () => {
  const module = import.meta.resolve("../../../apps/cli/test/pg/stall-observer.ts");
  const child = Bun.spawnSync([process.execPath, "-e", `
    import { readFileSync } from "node:fs";
    import { observe, observeLease } from ${JSON.stringify(module)};
    const count = () => readFileSync("/proc/thread-self/children", "utf8").trim().split(" ").filter(Boolean).length;
    observe()();
    const timer = globalThis.setInterval;
    let pulse;
    globalThis.setInterval = (fn, ms) => {
      pulse = fn;
      return timer(fn, ms);
    };
    const finish = await observeLease("document");
    console.log(count());
    // Simulate a timer closing the pipe before the phase finally block runs.
    const now = performance.now.bind(performance);
    performance.now = () => now() + 4100;
    pulse();
    await finish();
    console.log(count());
  `]);
  expect(child.exitCode).toBe(0);
  expect(child.stdout.toString().trim()).toBe("1\n0");
  expect(child.stderr.toString()).toBe("");
});

test.skipIf(process.platform !== "linux")("observer startup, reuse, failures and bounded runner output stay anonymous", () => {
  const root = mkdtempSync(join(tmpdir(), "pg-progress-"));
  const summary = join(root, "summary");
  const module = import.meta.resolve("../../../apps/cli/test/pg/stall-observer.ts");
  try {
    writeFileSync(summary, "");
    const child = Bun.spawnSync([process.execPath, "-e", `
      import { observe, observeLease, runnerProgress } from ${JSON.stringify(module)};
      import { readFileSync } from "node:fs";
      const path = process.env.GITHUB_STEP_SUMMARY;
      const now = performance.now.bind(performance);
      let calls = 0;
      performance.now = () => now() + 100 * calls++;
      observe()();
      performance.now = now;
      const spawn = Bun.spawn;
      Bun.spawn = () => { throw Error("canary"); };
      observe()();
      Bun.spawn = () => ({
        unref() {}, exited: Promise.resolve(1),
        stdin: { write() { throw Error("canary"); }, end() {} },
      });
      await observe()();
      Bun.spawn = (args, opts) => {
        args[4] = args[4].replace("if not -35 <= elapsed() < limit:", "if True:");
        return spawn(args, opts);
      };
      await observe()();
      let proc;
      Bun.spawn = (...args) => proc = spawn(...args);
      const finish = observe();
      for (let i = 0; i < 200 && !readFileSync(path, "utf8").includes("ready"); i++) await Bun.sleep(10);
      observe()();
      const release = await observeLease("document");
      await release();
      await finish();
      const stop = await observeLease("document");
      proc.kill("SIGKILL");
      await proc.exited;
      await stop();
      for (let i = 0; i < 8000; i++) runnerProgress("test");
    `], { env: {
      PATH: process.env.PATH, GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "slashsuite/omnislash",
      GITHUB_STEP_SUMMARY: summary, MOON_PROJECT_ID: "cli-db", MOON_TASK_ID: "test", MOON_TARGET: "cli-db:test",
    } });
    expect(child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
    const lines = readFileSync(summary, "utf8").trimEnd().split("\n");
    const events = lines.filter(line => line.startsWith("pg-progress observer "));
    expect(events.map(line => line.split(" ")[2]).filter(event => event !== "ready")).toEqual([
      "attempt", "clock", "attempt", "spawn", "attempt", "pipe", "attempt", "clock", "attempt", "attempt", "busy",
      "reuse", "disarm", "disarm", "attempt", "exit",
    ]);
    expect(events).toContain("pg-progress observer ready");
    expect(lines.at(-1)).toMatch(/^pg-progress runner exhausted \d+$/);
    expect(lines.filter(line => line.includes("runner")).join("\n").length + 1).toBeLessThanOrEqual(128 * 1024);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("drain follows actual release order, including empty, independent and rejected callbacks", async () => {
  const events: string[] = [];
  const trace = (kind: string, edge: string) => { events.push(kind + edge); };
  await releasePgLeases(trace);
  expect(events.splice(0)).toEqual(["empty+", "empty-"]);
  const lease = await freshPgStore();
  await releasePgLeases(trace);
  expect(events.splice(0)).toEqual([
    "reset+", "rollback+", "rollback-", "session+", "session-", "terminate+", "terminate-",
    "shape+", "shape-", "seed+", "seed-", "probe+", "probe-", "sequences+", "sequences-",
    "reset-", "store+", "storeClose+", "storeClose-", "store-",
  ]);
  await lease.release();
  const untrack = trackPgRelease(async () => { throw new Error("canary"); });
  try {
    await freshPgDatabase({ empty: true });
    await releasePgLeases(trace);
    expect(events).toEqual([
      "tracked+", "tracked!", "independent+", "close+", "close-", "drop+", "drop-", "independent-",
    ]);
  } finally { untrack(); }
}, PG_BUDGET);

test("a tracked release can finish later entries in the drain snapshot", async () => {
  const events: string[] = [];
  let releaseBoth = async () => {};
  const untrack = trackPgRelease(() => releaseBoth());
  try {
    const db = await freshPgDatabase({ empty: true });
    const lease = await freshPgStore();
    releaseBoth = async () => {
      await db.drop();
      await lease.release();
    };
    await releasePgLeases((kind, edge) => { events.push(kind + edge); });
    expect(events).toEqual([
      "tracked+", "tracked-", "independent+", "independent-", "reset+", "reset-", "store+", "store-",
    ]);
  } finally { untrack(); }
}, PG_BUDGET);

test.skipIf(process.platform !== "linux")("observer expiry cannot finish a held cleanup callback", async () => {
  const root = mkdtempSync(join(tmpdir(), "pg-expiry-"));
  const path = join(root, "summary");
  const pg = join(import.meta.dir, "../../../apps/cli/test/pg");
  try {
    writeFileSync(path, "");
    const child = Bun.spawn([process.execPath, "-e", `
      import { freshPgDb, releasePgLeases, stopPgHarness, trackPgRelease } from "${pg}/harness.ts";
      import { runnerProgress, drainProgress } from "${pg}/stall-observer.ts";
      import { readFileSync } from "node:fs";
      const read = () => readFileSync(process.env.GITHUB_STEP_SUMMARY, "utf8");
      try {
        runnerProgress("test");
        await freshPgDb({ observe: "document" });
        const untrack = trackPgRelease(async () => {
          untrack();
          for (let i = 0; i < 300; i++) {
            const tail = read().split("pg-progress runner drain 1")[1];
            if (tail.includes("pg-progress observer disarm")) {
              console.log(tail.includes("pg-stall "), tail.endsWith("pg-progress observer disarm\\n"));
              return;
            }
            await Bun.sleep(20);
          }
          console.log("missing disarm");
        });
        runnerProgress("drain");
        await releasePgLeases(drainProgress());
      } finally { await stopPgHarness(); }
    `], { stdout: "pipe", stderr: "pipe", env: {
      PATH: process.env.PATH, GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "slashsuite/omnislash",
      GITHUB_STEP_SUMMARY: path, MOON_PROJECT_ID: "cli-db", MOON_TASK_ID: "test", MOON_TARGET: "cli-db:test",
    } });
    const stdout = await new Response(child.stdout).text();
    const stderr = await new Response(child.stderr).text();
    expect(await child.exited).toBe(0);
    expect(stdout.trim()).toBe("true true");
    expect(stderr).not.toContain("canary");
    const tail = readFileSync(path, "utf8").split("pg-progress runner drain 1")[1]!;
    expect(tail.split("\n").filter(line => line.startsWith("D") || line.endsWith("disarm"))).toEqual([
      "D1.1R+", "D1.2R-", "D1.3T+", "pg-progress observer disarm", "D1.4T-", "D1.5F+", "D1.6F-",
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, PG_BUDGET);
